import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { createJiti } from "jiti";

const dir = mkdtempSync(join(tmpdir(), "easytier-"));
process.env.PI_CODING_AGENT_DIR = dir;
delete process.env.PI_WEB_EASYTIER;
after(() => rmSync(dir, { recursive: true, force: true }));

const { EASYTIER_BUILDS, EASYTIER_VERSION, cancelEasyTierDownload, downloadEasyTier, easyTierCore, easyTierStatus, unzipFile } = await createJiti(import.meta.url).import("./easytier.ts");

/** A zip of [path, contents] pairs, packed as EasyTier's are. */
function zip(...files) {
  const parts = [], directory = [];
  let at = 0;
  for (const [path, contents] of files) {
    const name = Buffer.from(path), body = deflateRawSync(contents);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(4, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(contents.length, 24);
    entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(local, name, Buffer.alloc(4), body);
    directory.push(entry, name);
    at += 34 + name.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

test("Pi Web downloads what the desktop apps bundle", () => {
  const [tag, ...lines] = readFileSync(new URL("../../packaging/easytier/release", import.meta.url), "utf8").trim().split(/\r?\n/);
  assert.equal(tag, `v${EASYTIER_VERSION}`);
  const pinned = Object.fromEntries(lines.map((line) => line.split(/\s+/).reverse()));
  assert.deepEqual(Object.keys(EASYTIER_BUILDS).sort(), ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"]);
  for (const { zip: name, sha256 } of Object.values(EASYTIER_BUILDS)) assert.equal(pinned[name], sha256, name);
});

test("one file comes out of a zip, whole or not at all", () => {
  const program = Buffer.from("program".repeat(1000));
  const packed = zip(["easytier/easytier-cli", Buffer.from("other")], ["easytier/easytier-core", program]);
  assert.deepEqual(unzipFile(packed, "easytier-core"), program);
  assert.throws(() => unzipFile(packed, "missing"), /no missing/);
  assert.throws(() => unzipFile(Buffer.from("<html>"), "easytier-core"), /not a zip/);
});

test("a download is kept only when it is the pinned one", { skip: !EASYTIER_BUILDS[`${process.platform}-${process.arch}`] }, async (t) => {
  const build = EASYTIER_BUILDS[`${process.platform}-${process.arch}`];
  const good = zip(["x/easytier-core", Buffer.from("#!/bin/sh\n")]);
  const own = { ...build };
  t.after(() => Object.assign(build, own));
  Object.assign(build, { size: good.length, sha256: createHash("sha256").update(good).digest("hex") });
  const done = async () => { while (easyTierStatus().downloading) await new Promise((resolve) => setTimeout(resolve, 5)); return easyTierStatus(); };
  const answers = [new Response(Buffer.from("x".repeat(good.length))), new Response("", { status: 404 }), new Response(good)];
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url) => { urls.push(url); return answers.shift(); });

  downloadEasyTier();
  assert.deepEqual(easyTierStatus().downloading, { received: 0 });
  downloadEasyTier();
  assert.equal(urls.length, 1, "one at a time");
  assert.equal((await done()).error, "the download is damaged");
  assert.equal(easyTierCore(), null);
  downloadEasyTier();
  assert.equal((await done()).error, "GitHub answered 404");

  mkdirSync(join(dir, "pi-web-easytier", `${process.platform}-${process.arch}`, "v1.0.0"), { recursive: true });
  downloadEasyTier();
  const status = await done();
  assert.deepEqual([status.error, status.ready], [null, true]);
  assert.equal(statSync(easyTierCore()).mode & 0o777, 0o755);
  assert.ok(!existsSync(join(dir, "pi-web-easytier", `${process.platform}-${process.arch}`, "v1.0.0")), "older versions go");
});

test("on Windows the DLL it does not start without comes along", async (t) => {
  const own = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...own, value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", own));
  const windows = await createJiti(import.meta.url, { moduleCache: false }).import("./easytier.ts");
  const build = windows.EASYTIER_BUILDS[`win32-${process.arch}`];
  const download = async (...files) => {
    const packed = zip(...files);
    Object.assign(build, { size: packed.length, sha256: createHash("sha256").update(packed).digest("hex") });
    t.mock.method(globalThis, "fetch", async () => new Response(packed));
    windows.downloadEasyTier();
    while (windows.easyTierStatus().downloading) await new Promise((resolve) => setTimeout(resolve, 5));
    return windows.easyTierStatus();
  };
  const program = ["easytier-windows/easytier-core.exe", Buffer.from("MZ program")];
  assert.match((await download(program)).error, /no Packet\.dll/);
  assert.equal(windows.easyTierCore(), null);
  const status = await download(program, ["easytier-windows/Packet.dll", Buffer.from("MZ library")], ["easytier-windows/wintun.dll", Buffer.from("MZ unused")]);
  assert.deepEqual([status.error, status.ready], [null, true]);
  const folder = join(dir, "pi-web-easytier", `win32-${process.arch}`, `v${EASYTIER_VERSION}`);
  assert.equal(windows.easyTierCore(), join(folder, "easytier-core.exe"));
  assert.deepEqual(readdirSync(folder).sort(), ["Packet.dll", "easytier-core.exe"]);
  assert.equal(readFileSync(join(folder, "Packet.dll"), "utf8"), "MZ library");
});

test("a cancelled download leaves no error", { skip: !EASYTIER_BUILDS[`${process.platform}-${process.arch}`] }, async (t) => {
  t.mock.method(globalThis, "fetch", (url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  downloadEasyTier();
  cancelEasyTierDownload();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([easyTierStatus().downloading, easyTierStatus().error], [null, null]);
});
