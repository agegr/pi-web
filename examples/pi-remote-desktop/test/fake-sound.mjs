#!/usr/bin/env node
// mac/sound.swift for tests, on any system: it records nothing and gives sound.fixture again and
// again, 440 Hz on the left and 660 Hz on the right. Files in FAKE_DRIVER steer it: `soundless` (macOS
// gives none), `quiet` (nothing plays). It notes its start and its end in `log` there.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const folder = process.env.FAKE_DRIVER;
const has = (name) => existsSync(join(folder, name));
const note = (line) => appendFileSync(join(folder, "log"), `${line}\n`);

const bytes = readFileSync(join(import.meta.dirname, "sound.fixture"));
const packets = [];
for (let at = 0; at < bytes.length; at += 2 + bytes.readUInt16LE(at)) packets.push(bytes.subarray(at + 2, at + 2 + bytes.readUInt16LE(at)));

function send(packet) {
  const head = Buffer.alloc(9);
  head.writeUInt32LE(packet.length + 5, 0);
  head[4] = 13;
  process.stdout.write(Buffer.concat([head, packet]));
}

note("sound start");
if (has("soundless")) {
  console.error("macOS gives no sound");
  process.exit(1);
}
process.stdin.on("end", () => { note("sound end"); process.exit(0); });
process.stdin.resume();

const began = performance.now();
let next = 0;
let wasQuiet = true;
setInterval(() => {
  for (; next * 20 < performance.now() - began; next++) {
    const isQuiet = has("quiet");
    if (!isQuiet) send(packets[next % packets.length]);
    else if (!wasQuiet) send(Buffer.alloc(0));
    wasQuiet = isQuiet;
  }
}, 10);
