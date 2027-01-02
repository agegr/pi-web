// The parts of the Mac launcher that decide who gets in, compiled with a small
// program around them and run in a scratch home folder.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const skip = process.platform !== "darwin" || spawnSync("xcrun", ["--find", "swiftc"]).status !== 0;
const dir = realpathSync(mkdtempSync(join(tmpdir(), "launcher-")));
const home = join(dir, "home");
const children = [];
// UserDefaults of each scratch home. CFFIXED_USER_HOME does not move them: they are in the real one until the end.
const domains = [];
after(() => {
  for (const child of children) child.kill("SIGKILL");
  for (const domain of domains) {
    spawnSync("defaults", ["delete", domain]);
    rmSync(join(homedir(), "Library/Preferences", `${domain}.plist`), { force: true });
  }
  rmSync(dir, { recursive: true, force: true });
});

const main = `
import Foundation
let appName = "Pi Web"
struct LaunchError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}
let env = ProcessInfo.processInfo.environment
// By name, as the app's own: one at a path does not keep a switch turned off.
let defaults = UserDefaults(suiteName: env["DEFAULTS"]!)!
let piWeb = PiWeb(node: URL(fileURLWithPath: env["NODE"]!), script: URL(fileURLWithPath: env["SCRIPT"]!), environment: env)
let arguments = CommandLine.arguments
switch arguments[1] {
case "old":
    // What an older app left: its password file and its two switches.
    try FileManager.default.createDirectory(at: RemoteAccess.folder, withIntermediateDirectories: true)
    try arguments[2].write(to: RemoteAccess.folder.appendingPathComponent("remote-access-password"), atomically: true, encoding: .utf8)
    defaults.set(arguments[3] == "phone", forKey: "phoneAccess")
    RemoteAccess.enabled = true
case "move":
    OldSettings.move(to: piWeb, with: URL(fileURLWithPath: env["MOVE"]!))
case "set":
    do { try piWeb.setPassword(arguments[2]); print("saved") } catch { print("error:", error.localizedDescription) }
case "switch":
    print(RemoteAccess.enabled)
default:
    print(RemoteAccess.hostname(piWeb))
}
`;

// pi-web's set-password, as the contract has it, and a line per run.
const standIn = `
const fs = require("fs");
const [, , command, flag] = process.argv;
const dir = process.env.PI_CODING_AGENT_DIR;
const file = dir + "/pi-web-password";
const stored = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const input = flag === "--check" ? "" : fs.readFileSync(0, "utf8");
fs.appendFileSync(dir + "/runs", JSON.stringify([command, flag ?? null, input]) + "\\n");
if (flag === "--check") process.exit(stored ? 0 : 1);
if (input.length < 8) { console.error("The password needs at least 8 characters."); process.exit(1); }
fs.writeFileSync(file, input, { mode: 0o600 });
`;

// For move-old-settings.cjs, which has a test of its own.
const moveStandIn = `
const fs = require("fs");
const dir = process.env.PI_CODING_AGENT_DIR;
fs.appendFileSync(dir + "/runs", JSON.stringify([...process.argv.slice(2), fs.readFileSync(0, "utf8")]) + "\\n");
process.exit(fs.existsSync(dir + "/fail") ? 1 : 0);
`;

test("the Mac launcher", { skip }, async (t) => {
  const source = (name) => fileURLToPath(new URL(`./launcher/${name}.swift`, import.meta.url));
  writeFileSync(join(dir, "main.swift"), main);
  writeFileSync(join(dir, "pi-web.js"), standIn);
  writeFileSync(join(dir, "move.js"), moveStandIn);
  execFileSync("xcrun", ["swiftc", "-Onone", "-o", join(dir, "launcher-test"), join(dir, "main.swift"), source("remote-access"), source("password")]);

  let agent;
  let appHome;
  const fresh = () => {
    appHome = mkdtempSync(join(dir, "home-"));
    agent = join(appHome, ".pi/agent");
    mkdirSync(agent, { recursive: true });
    domains.push(`pi-web-${basename(dir)}-${basename(appHome)}`);
  };
  // The app's environment, with PI_CODING_AGENT_DIR as a shell profile may set it.
  const run = (...args) => execFileSync(join(dir, "launcher-test"), args, {
    env: { ...process.env, CFFIXED_USER_HOME: appHome, DEFAULTS: domains.at(-1), PI_CODING_AGENT_DIR: agent, NODE: process.execPath, SCRIPT: join(dir, "pi-web.js"), MOVE: join(dir, "move.js") },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const runs = () => existsSync(join(agent, "runs")) ? readFileSync(join(agent, "runs"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  const password = () => readFileSync(join(agent, "pi-web-password"), "utf8");

  await t.test("hands a new password to pi-web on stdin and passes on its reason", () => {
    fresh();
    assert.equal(run("set", "a-new-one-here"), "saved");
    assert.equal(password(), "a-new-one-here");
    assert.equal(run("set", "short"), "error: The password needs at least 8 characters.");
    assert.deepEqual(runs(), [["set-password", null, "a-new-one-here"], ["set-password", null, "short"]]);
  });

  await t.test("a network switch left on without a password turns off", () => {
    fresh();
    run("old", "ignored-here", "lan");
    assert.equal(run("hostname"), "127.0.0.1");
    assert.equal(run("switch"), "false", "at the next start too");
    run("old", "ignored-here", "lan");
    run("set", "now-there-is-one");
    assert.equal(run("hostname"), "0.0.0.0");
    assert.equal(run("switch"), "true");
  });

  await t.test("has what an older app kept moved once, and again only after a failure", () => {
    fresh();
    run("old", "the-old-password", "phone");
    writeFileSync(join(agent, "fail"), "");
    run("move");
    rmSync(join(agent, "fail"));
    run("move");
    run("move");
    const moved = [join(dir, "pi-web.js"), join(appHome, "Library/Application Support/Pi Web/phone-access.json"), "on", "the-old-password"];
    assert.deepEqual(runs().map(([script, file, ...rest]) => [script, realpathSync(join(file, "..")) + "/phone-access.json", ...rest]), [moved, moved]);
    fresh();
    run("move");
    assert.deepEqual(runs()[0].slice(2), ["off", ""], "a new user");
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
