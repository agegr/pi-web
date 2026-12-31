// Checks a built driver on its own system: it starts with nothing else installed, says its version and
// answers. Adapted from the check-driver scripts of pi-roam-computer-use (MIT, Copyright (c) 2026 Mario
// Zechner), with this extension's protocol module in place of the plugin's.
//
//   node check-driver.mjs <file> [the version it has to be]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { Decoder, encodeJson, KIND, parseJson, PROTOCOL } from "./frames.ts";

const [file, version] = process.argv.slice(2);
const isWindows = process.platform === "win32";
if (isWindows) assert.doesNotMatch(readFileSync(file, "latin1"), /\b(?:vcruntime|msvcp|ucrtbased|libunwind|libgcc)[\w-]*\.dll/i);
const child = spawn(file, { stdio: ["pipe", "pipe", "inherit"], timeout: 60_000 });
const closed = once(child, "close");
let said;
let checked = false;
const decoder = new Decoder(({ kind, id, body }) => {
  const fields = parseJson(body);
  if (!said) {
    assert.deepEqual([kind, id], [KIND.hello, 0]);
    said = fields.version;
    assert.equal(fields.protocol, PROTOCOL);
    if (version) assert.equal(said, version);
    assert.equal(fields.system, isWindows ? "windows" : "macos");
    child.stdin.write(encodeJson(KIND.request, 1, { do: "status" }));
  } else {
    assert.ok(!checked);
    assert.deepEqual([kind, id], [KIND.answer, 1]);
    assert.equal(fields.permissions.length, isWindows ? 0 : 2);
    if (isWindows) assert.equal(typeof fields.signedIn, "boolean");
    checked = true;
    child.stdin.end();
  }
});
child.stdout.on("data", (bytes) => decoder.push(bytes));
assert.equal((await closed)[0], 0);
assert.ok(checked, "No status reply");
console.log(`Checked ${said}`);
