// The parts of the Mac launcher that decide who gets in, compiled with a small
// program around them and run in a scratch home folder.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const skip = process.platform !== "darwin" || spawnSync("xcrun", ["--find", "swiftc"]).status !== 0;
const dir = realpathSync(mkdtempSync(join(tmpdir(), "launcher-")));
const home = join(dir, "home");
const children = [];
after(() => {
  for (const child of children) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

const main = `
import Foundation
let appName = "Pi Web"
func show(_ label: String) { print(label, RemoteAccess.enabled, PhoneAccess.enabled) }
switch CommandLine.arguments[1] {
case "switches":
    try RemoteAccess.setFirstPassword("the-first-one")
    RemoteAccess.enabled = true
    show("lan on:")
    try FileManager.default.removeItem(at: RemoteAccess.folder)
    show("password gone:")
    try RemoteAccess.setFirstPassword("another-one")
    PhoneAccess.enabled = true
    show("phone alone:")
    try RemoteAccess.setPassword("a-changed-one")
    show("password changed:")
case "wait":
    print("up")
    fflush(stdout)
    sleep(60)
default:
    print(PhoneAccess.cores().map(String.init).joined(separator: ","))
    PhoneAccess().sweep()
    print("left", PhoneAccess.cores().count)
}
`;

test("the Mac launcher", { skip }, async (t) => {
  const source = (name) => fileURLToPath(new URL(`./launcher/${name}.swift`, import.meta.url));
  writeFileSync(join(dir, "main.swift"), main);
  mkdirSync(join(home, "Library"), { recursive: true });
  execFileSync("xcrun", ["swiftc", "-Onone", "-o", join(dir, "launcher-test"), join(dir, "main.swift"), source("remote-access"), source("phone-access")]);
  const run = (mode) => execFileSync(join(dir, "launcher-test"), [mode], { env: { ...process.env, CFFIXED_USER_HOME: home }, encoding: "utf8" }).trim().split("\n");

  await t.test("a new first password brings back no switch left on beside a lost one", () => {
    assert.deepEqual(run("switches"), ["lan on: true false", "password gone: false false", "phone alone: false true", "password changed: false true"]);
  });

  await t.test("an easytier-core whose helper was killed is found and ended; another program's is not", async () => {
    // This program again: macOS kills a copy of one of its own, such as sleep.
    const place = async (path) => {
      mkdirSync(join(path, ".."), { recursive: true });
      cpSync(join(dir, "launcher-test"), path);
      const child = spawn(path, ["wait"], { stdio: ["ignore", "pipe", "ignore"] });
      children.push(child);
      await new Promise((resolve, reject) => child.stdout.once("data", resolve).once("end", () => reject(new Error("it did not start"))));
      return { child, ended: new Promise((resolve) => child.once("exit", (_, signal) => resolve(signal))) };
    };
    const ours = await place(join(home, "Library/Caches/Pi Web/runtime/0.0.0-1/easytier/easytier-core"));
    const other = await place(join(home, "elsewhere/easytier/easytier-core"));
    assert.deepEqual(run("sweep"), [String(ours.child.pid), "left 0"]);
    assert.equal(await ours.ended, "SIGKILL");
    assert.equal(other.child.exitCode ?? other.child.signalCode, null);
  });
});

const updaterMain = `
import Foundation
let appName = "Pi Web"
struct LaunchError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
func L(_ key: String, _ args: String...) -> String { key }
let updater = Updater()
do {
    try await updater.checkNow()
    print(updater.available.map { "\\($0.version) \\($0.url)" } ?? "up to date")
    if updater.available != nil { print(try await updater.prepare(replacing: Bundle.main.bundleURL).lastPathComponent) }
} catch { print("error:", error.localizedDescription) }
`;

test("the Mac app's update check", { skip }, async (t) => {
  const bin = join(dir, "updater-test");
  mkdirSync(join(dir, "updater"));
  writeFileSync(join(dir, "updater/main.swift"), updaterMain);
  execFileSync("xcrun", ["swiftc", "-Onone", "-o", bin, join(dir, "updater/main.swift"), fileURLToPath(new URL("./launcher/updater.swift", import.meta.url))]);

  // Without a bundle around it, the program's own version is 0.
  let release = {};
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    // GitHub answers releases/latest/download/<name> with two redirects.
    const next = { "/latest": "/tagged", "/tagged": "/asset" }[request.url];
    if (next) return response.writeHead(302, { location: next }).end();
    const body = request.url === "/asset" ? release.feed : request.url === "/app.zip" ? release.zip : null;
    if (body == null) return response.writeHead(404).end("Not Found");
    response.writeHead(200, { "content-type": "application/octet-stream" }).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const check = (next) => {
    release = next;
    requests.length = 0;
    return new Promise((resolve, reject) => {
      let out = "";
      const child = spawn(bin, { env: { ...process.env, CFFIXED_USER_HOME: home, PI_WEB_UPDATE_URL: `${origin}/latest` }, stdio: ["ignore", "pipe", "inherit"] });
      children.push(child);
      child.stdout.setEncoding("utf8").on("data", (text) => { out += text; });
      child.once("error", reject).once("close", () => resolve(out.trim().split("\n")));
    });
  };

  // What the build writes, with the zip served from here.
  const zip = join(dir, "Pi-Web-macos-arm64.zip");
  writeFileSync(zip, "not an app");
  execFileSync(process.execPath, [fileURLToPath(new URL("../update-feed.mjs", import.meta.url)), zip, "1.2.3"]);
  const written = JSON.parse(readFileSync(join(dir, "Pi-Web-macos-arm64.json"), "utf8"));
  const feed = JSON.stringify({ ...written, url: `${origin}/app.zip` });

  await t.test("finds a newer version and reads the feed again before the download", async () => {
    const [found, prepared] = await check({ feed, zip: readFileSync(zip) });
    assert.equal(found, `1.2.3 ${origin}/app.zip`);
    // The digest is right, so it gets as far as unpacking what is no zip.
    assert.match(prepared, /ditto exited/);
    assert.deepEqual(requests, ["/latest", "/tagged", "/asset", "/latest", "/tagged", "/asset", "/app.zip"]);
  });

  await t.test("refuses a zip that is not the one the feed describes", async () => {
    assert.deepEqual((await check({ feed, zip: "something else" }))[1], "error: update.badDownload");
  });

  await t.test("is up to date with the same version, and cannot tell without the file", async () => {
    assert.deepEqual(await check({ feed: JSON.stringify({ ...written, version: "0" }) }), ["up to date"]);
    assert.deepEqual(await check({}), ["error: update.tryLater"]);
  });
});
