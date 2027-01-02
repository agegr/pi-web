import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createJiti } from "jiti";
import { zip } from "./zip.fake.mjs";

const dir = mkdtempSync(join(tmpdir(), "easytier-"));
process.env.PI_CODING_AGENT_DIR = dir;
delete process.env.PI_WEB_EASYTIER;
after(() => rmSync(dir, { recursive: true, force: true }));

const { EASYTIER_BUILDS, EASYTIER_VERSION, cancelEasyTierDownload, downloadEasyTier, easyTierCore, easyTierStatus, isOutdatedEasyTier, removeOtherEasyTiers, unzipFile } = await createJiti(import.meta.url).import("./easytier.ts");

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

  await downloadEasyTier();
  const status = easyTierStatus();
  assert.deepEqual([status.error, status.ready, status.downloading], [null, true, null]);
  assert.equal(statSync(easyTierCore()).mode & 0o777, 0o755);
  rmSync(join(dir, "pi-web-easytier"), { recursive: true });
});

test("another version runs until the pinned one is there, and goes once that runs", { skip: !EASYTIER_BUILDS[`${process.platform}-${process.arch}`] }, (t) => {
  const folder = join(dir, "pi-web-easytier", `${process.platform}-${process.arch}`);
  t.after(() => { delete process.env.PI_WEB_EASYTIER; rmSync(join(dir, "pi-web-easytier"), { recursive: true }); });
  const program = process.platform === "win32" ? "easytier-core.exe" : "easytier-core";
  const put = (version) => {
    mkdirSync(join(folder, version), { recursive: true });
    writeFileSync(join(folder, version, program), "");
    return join(folder, version, program);
  };
  assert.equal(isOutdatedEasyTier(easyTierCore()), false, "none is not an old one");
  put("v1.9.0");
  const old = put("v1.10.0");
  mkdirSync(join(folder, "v1.11.0"));  // Without the program: a download that broke off.
  assert.equal(easyTierCore(), old);
  assert.equal(easyTierStatus().ready, true);
  assert.equal(isOutdatedEasyTier(old), true);
  process.env.PI_WEB_EASYTIER = old;
  assert.equal(isOutdatedEasyTier(easyTierCore()), false, "a given one is the user's to change");
  delete process.env.PI_WEB_EASYTIER;
  removeOtherEasyTiers(old);
  const pinned = put(`v${EASYTIER_VERSION}`);
  assert.equal(easyTierCore(), pinned);
  assert.equal(readdirSync(folder).length, 4, "nothing goes before the pinned one runs");
  removeOtherEasyTiers(pinned);
  assert.deepEqual(readdirSync(folder), [`v${EASYTIER_VERSION}`]);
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
