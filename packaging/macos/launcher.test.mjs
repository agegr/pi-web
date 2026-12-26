// The parts of the Mac launcher that decide who gets in, compiled with a small
// program around them and run in a scratch home folder.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
