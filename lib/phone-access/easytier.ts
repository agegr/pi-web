import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { getAgentDir } from "../../bin/run-records.js";
import type { EasyTierStatus } from "./types";

// EasyTier's easytier-core, which carries a phone's connection. The desktop
// apps bundle it and name it in PI_WEB_EASYTIER; elsewhere it is downloaded
// from EasyTier's own release once the user agrees. A later Pi Web may pin a
// later version: the one there runs until runtime.ts has fetched that.

/** As packaging/easytier/release pins it for the desktop apps; a test holds the two together. */
export const EASYTIER_VERSION = "2.7.2";

/** By platform and architecture. The Linux ones are static and run on any distribution. */
export const EASYTIER_BUILDS: Record<string, { zip: string; size: number; sha256: string } | undefined> = {
  "linux-x64": { zip: "easytier-linux-x86_64-v2.7.2.zip", size: 32_181_435, sha256: "5778924eea15fc83f5019cbc26f578bb7d20e9e597c9306244d3561304b1329f" },
  "linux-arm64": { zip: "easytier-linux-aarch64-v2.7.2.zip", size: 26_380_391, sha256: "61e122eb92a778f8128629ebf4e606ba9f16adf1ca734e0b8a120cef0cd22234" },
  "darwin-x64": { zip: "easytier-macos-x86_64-v2.7.2.zip", size: 43_180_991, sha256: "e9b7faff2c159d5a50d4a14c276f9115931d368df1950e717bca9895276f4797" },
  "darwin-arm64": { zip: "easytier-macos-aarch64-v2.7.2.zip", size: 39_071_391, sha256: "03f862277038030a58b875c2d091a3933727669bc1ad1ec77dda90bd15ccf9ab" },
  "win32-x64": { zip: "easytier-windows-x86_64-v2.7.2.zip", size: 42_236_689, sha256: "db80fa6721df18cd2a11df9a9ee5061fc39d6ce2ffca005f213eb2b5d9c8bc95" },
  "win32-arm64": { zip: "easytier-windows-arm64-v2.7.2.zip", size: 39_429_424, sha256: "f6e7ccc25da79bcf8ee187625016cd0683795f06ee29c47231cc40a4e1ef6370" },
};

const PROGRAM = process.platform === "win32" ? "easytier-core.exe" : "easytier-core";
/**
 * What is kept of the zip, the program last: once it is there, all is. On
 * Windows it does not start without the DLL, which is Npcap's: EasyTier passes
 * it on to the user here, as Pi Web may not (the desktop app has a stand-in).
 */
const FILES = process.platform === "win32" ? ["Packet.dll", PROGRAM] : [PROGRAM];

const PLATFORM = `${process.platform}-${process.arch}`;
const build = () => EASYTIER_BUILDS[PLATFORM];
const downloadUrl = (zip: string) => `https://github.com/EasyTier/EasyTier/releases/download/v${EASYTIER_VERSION}/${zip}`;

/** No data for this long: the connection is stuck. */
const STALL_MS = 30_000;

interface Download {
  received: number;
  abort: AbortController;
  /** When it is over, however it went. */
  over: Promise<void>;
}

interface Store {
  download: Download | null;
  error: string | null;
}

// Each route has its own copy of this module.
const STORE: symbol = Symbol.for("pi-web:easytier-download");
const store = (): Store => ((globalThis as Record<symbol, unknown>)[STORE] ??= { download: null, error: null }) as Store;

/**
 * Next to Pi Web's other files and not in its package, which an update
 * replaces. In Docker only this folder is kept, and a Mac may share it with a
 * container.
 */
const downloads = () => join(getAgentDir(), "pi-web-easytier", PLATFORM);
const PINNED = `v${EASYTIER_VERSION}`;
const downloadedCore = () => join(downloads(), PINNED, PROGRAM);

/** Versions that another Pi Web downloaded, the newest first. */
function otherVersions(): string[] {
  try {
    return readdirSync(downloads()).filter((name) => name !== PINNED)
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  } catch {
    return [];
  }
}

/** The program to run, or null while there is none. Another version than the pinned one is better than none. */
export function easyTierCore(): string | null {
  const given = process.env.PI_WEB_EASYTIER;
  if (given && existsSync(given)) return given;
  return [PINNED, ...otherVersions()].map((name) => join(downloads(), name, PROGRAM)).find((path) => existsSync(path)) ?? null;
}

/** Whether `core` is a download of another version than the pinned one, which there is for this system. */
export const isOutdatedEasyTier = (core: string | null): boolean =>
  core !== null && build() !== undefined && core !== process.env.PI_WEB_EASYTIER && core !== downloadedCore();

/** Once `core` is what runs. Not before: Windows does not let go of a running program. */
export function removeOtherEasyTiers(core: string): void {
  if (core !== downloadedCore()) return;
  for (const name of otherVersions()) {
    try {
      rmSync(join(downloads(), name), { recursive: true, force: true });
    } catch {}  // The next start tries again.
  }
}

export function easyTierStatus(): EasyTierStatus {
  const { download, error } = store();
  const offered = build();
  return {
    version: EASYTIER_VERSION,
    ready: easyTierCore() !== null,
    downloadSize: offered?.size ?? null,
    downloadUrl: offered ? downloadUrl(offered.zip) : null,
    downloading: download && { received: download.received },
    error,
  };
}

/** One file out of a zip, found in the directory at its end. Of zip's ways to pack only EasyTier's. */
export function unzipFile(zip: Buffer, name: string): Buffer {
  const end = zip.lastIndexOf("PK\u0005\u0006", undefined, "latin1");
  if (end < 0) throw new Error("not a zip file");
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const [method, packed, size] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)];
    const [nameLength, extraLength, commentLength] = [28, 30, 32].map((offset) => zip.readUInt16LE(at + offset));
    const path = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if (path === name || path.endsWith(`/${name}`)) {
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const body = zip.subarray(start, start + packed);
      const file = method === 8 ? inflateRawSync(body) : body;
      if (file.length !== size) throw new Error(`${name} is damaged in the zip file`);
      return file;
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`no ${name} in the zip file`);
}

async function fetchZip(url: string, size: number, download: Download): Promise<Buffer> {
  let stall = setTimeout(() => {}, 0);
  const alive = () => {
    clearTimeout(stall);
    stall = setTimeout(() => download.abort.abort(new Error("the server stopped answering")), STALL_MS);
  };
  try {
    alive();
    // The global fetch goes through the network proxy of Settings (lib/http-dispatcher.ts).
    const response = await fetch(url, { signal: download.abort.signal });
    if (!response.ok || !response.body) throw new Error(`GitHub answered ${response.status}`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      alive();
      download.received += chunk.length;
      if (download.received > size) break;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(stall);
  }
}

/**
 * Starts the download, if none runs, and resolves when it is over; whether it
 * failed is in the status. It goes on when the page that asked is closed.
 */
export function downloadEasyTier(): Promise<void> {
  const state = store();
  const wanted = build();
  if (state.download) return state.download.over;
  if (!wanted) return Promise.resolve();
  const download: Download = { received: 0, abort: new AbortController(), over: Promise.resolve() };
  state.download = download;
  state.error = null;
  download.over = (async () => {
    const zip = await fetchZip(downloadUrl(wanted.zip), wanted.size, download);
    if (createHash("sha256").update(zip).digest("hex") !== wanted.sha256) throw new Error("the download is damaged");
    install(FILES.map((name) => [name, unzipFile(zip, name)]));
  })().catch((error: Error & { cause?: Error }) => {
    // undici says only "fetch failed"; why is in its cause.
    if (state.download === download) state.error = error.cause?.message || error.message;
  }).finally(() => {
    if (state.download === download) state.download = null;
  });
  return download.over;
}

function install(files: [name: string, contents: Buffer][]): void {
  const folder = dirname(downloadedCore());
  mkdirSync(folder, { recursive: true });
  for (const [name, contents] of files) {
    const temp = join(folder, `${name}.${process.pid}.tmp`);
    writeFileSync(temp, contents);
    chmodSync(temp, 0o755);
    renameSync(temp, join(folder, name));
  }
}

export function cancelEasyTierDownload(): void {
  const state = store();
  const { download } = state;
  state.download = null;
  download?.abort.abort();
}
