// A driver for tests, on any system: it speaks the real protocol and operates nothing. Files in
// FAKE_DRIVER steer it: `denied` (the permissions that are missing, a line each), `locked`, `windows`, `administrator`, `hung` (it answers
// nothing), `broken` (it ends as it starts). What it is asked goes to `log` there, a line each. With `fixture`, a recording of the Mac's driver, it shows that. A ping sends the
// event in `event`, of the last view.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const folder = process.env.FAKE_DRIVER;
const has = (name) => existsSync(join(folder, name));
const note = (line) => appendFileSync(join(folder, "log"), `${line}\n`);

function send(kind, id, body) {
  for (let at = 0; at === 0 || at < body.length; at += 65536) {
    const part = body.subarray(at, at + 65536);
    const head = Buffer.alloc(9);
    head.writeUInt32LE(part.length + 5, 0);
    head[4] = at + 65536 < body.length ? kind | 0x80 : kind;
    head.writeUInt32LE(id, 5);
    process.stdout.write(Buffer.concat([head, part]));
  }
}
const say = (kind, id, fields) => send(kind, id, Buffer.from(JSON.stringify(fields)));

function recorded() {
  if (!has("fixture")) return [{ kind: 7, body: Buffer.from("picture") }];
  const bytes = readFileSync(join(folder, "fixture"));
  const messages = [];
  for (let at = 0; at < bytes.length; at += 5 + bytes.readUInt32LE(at)) {
    messages.push({ kind: bytes[at + 4], body: bytes.subarray(at + 5, at + 5 + bytes.readUInt32LE(at)) });
  }
  return messages;
}

const ACCESSIBILITY = "Accessibility";
const RECORDING = "Screen & System Audio Recording";
/** What was missing once stays so for this process, as on a Mac: only a new one sees it given. */
const denied = new Set();
function isMissing(permission) {
  if (has("denied") && readFileSync(join(folder, "denied"), "utf8").split("\n").includes(permission)) denied.add(permission);
  return denied.has(permission);
}
const refuse = (id, permission) =>
  say(4, id, { code: "not_permitted", message: "macOS does not allow this yet.", permission, holder: "Terminal" });

const did = new Map();
let shown = 0;

function answer(id, request) {
  note(JSON.stringify(request));
  if (has("hung")) return;
  switch (request.do) {
    case "view": {
      if (isMissing(RECORDING)) return refuse(id, RECORDING);
      if (has("locked")) return say(4, id, { code: "locked", message: "The screen is locked." });
      const displays = [{ display: 1, name: "Built-in", main: true }, { display: 2, name: "Studio", main: false }];
      shown = id;
      say(3, id, { codec: "h264", width: 640, height: 360, displays, ...(has("windows") && { system: "windows" }) });
      for (const { kind, body } of recorded()) send(kind, id, body);
      return;
    }
    case "control":
      if (request.on && isMissing(ACCESSIBILITY)) return refuse(id, ACCESSIBILITY);
      if (request.on && has("administrator")) return say(4, id, { code: "unsupported", message: "Administrator window" });
      if (request.on) say(6, request.stream, { used: false });
      return say(3, id, { controls: request.on });
    case "status":
    case "permissions": {
      const permissions = has("windows") ? [] : [ACCESSIBILITY, RECORDING].map((name) => ({ name, granted: !isMissing(name) }));
      return say(3, id, { permissions, holder: { name: "Terminal" }, locked: has("locked") });
    }
    default:
      if (request.do === "ping" && has("event")) say(6, shown, JSON.parse(readFileSync(join(folder, "event"), "utf8")));
      return say(3, id, {});
  }
}

note(`start ${process.pid}`);
if (has("broken")) {
  console.error("this computer cannot run it");
  process.exit(3);
}
say(1, 0, { protocol: 2, version: "fake", system: has("windows") ? "windows" : "macos", pid: process.pid });
let rest = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  rest = Buffer.concat([rest, chunk]);
  while (rest.length >= 4 && rest.length >= rest.readUInt32LE(0) + 4) {
    const end = rest.readUInt32LE(0) + 4;
    const [kind, id, body] = [rest[4], rest.readUInt32LE(5), rest.subarray(9, end)];
    if (kind === 2) answer(id, JSON.parse(body));
    if (kind === 9) {
      note(`input ${body.toString("hex")}`);
      did.set(id, (did.get(id) ?? 0) + 1);
      if (body[0] !== 1) say(6, id, { did: did.get(id) });
    }
    if (kind === 10) note(`drawn ${body.readUInt32LE(0)} ${body.readUInt32LE(4)} size ${body.readUInt16LE(10)} ${body.readUInt16LE(12)}`);
    rest = rest.subarray(end);
  }
});
process.stdin.on("end", () => { note("end"); process.exit(0); });
