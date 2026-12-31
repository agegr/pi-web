// Adapted from pi-roam-computer-use's check-driver-windows.mjs (MIT, Copyright (c) 2026 Mario Zechner).
// Use our protocol module so a driver build needs no installation of the upstream plugin.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { Decoder, encodeJson, KIND, parseJson, PROTOCOL } from "../frames.ts";

const [file, version] = process.argv.slice(2);
assert.doesNotMatch(readFileSync(file, "latin1"), /\b(?:vcruntime|msvcp|ucrtbased|libunwind|libgcc)[\w-]*\.dll/i);
const child = spawn(file, { stdio: ["pipe", "pipe", "inherit"], timeout: 60_000 });
const closed = once(child, "close");
let greeted = false;
let checked = false;
const decoder = new Decoder(({ kind, id, body }) => {
  const fields = parseJson(body);
  if (!greeted) {
    assert.deepEqual([kind, id], [KIND.hello, 0]);
    greeted = true;
    assert.equal(fields.protocol, PROTOCOL);
    assert.equal(fields.version, version);
    assert.equal(fields.system, "windows");
    child.stdin.write(encodeJson(KIND.request, 1, { do: "status" }));
  } else {
    assert.ok(!checked);
    assert.deepEqual([kind, id], [KIND.answer, 1]);
    assert.deepEqual(fields.permissions, []);
    assert.equal(typeof fields.signedIn, "boolean");
    checked = true;
    child.stdin.end();
  }
});
child.stdout.on("data", (bytes) => decoder.push(bytes));
assert.equal((await closed)[0], 0);
assert.ok(checked, "No Windows status reply");
console.log(`Checked ${version}`);
