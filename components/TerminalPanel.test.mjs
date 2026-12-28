import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createTerminalWriter, terminalRequest } from "../lib/terminal-client.ts";
import { orderedTerminalInput } from "../lib/terminal-input-order.ts";

const wait = () => setImmediate();

test("terminal errors preserve server diagnostics and explain non-JSON responses", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  for (const body of [null, "<html>Server error</html>", "null"]) {
    fetch.mock.mockImplementation(async () => new Response(body, { status: 500 }));
    await assert.rejects(terminalRequest("/api/terminal"), /HTTP 500.*pi-web server log/);
  }
  fetch.mock.mockImplementation(async () => Response.json({ error: "Native module missing; run npm rebuild node-pty" }, { status: 500 }));
  await assert.rejects(terminalRequest("/api/terminal"), /Native module missing; run npm rebuild node-pty/);
});

test("ordered input is sent without waiting for the previous response, and resize uses its own channel", async (t) => {
  const received = [];
  let finishFirst;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    received.push(body);
    if (received.length === 1) await new Promise((resolve) => { finishFirst = resolve; });
    return Response.json({ success: true });
  });
  const writer = createTerminalWriter("id", assert.fail);
  writer.write("a");
  await wait();
  writer.resize(100, 30);
  writer.write("b\r");
  await wait();
  // All three leave the browser before the first response comes back.
  assert.equal(received.length, 3);
  assert.equal(received[0].type, "input");
  assert.equal(received[0].data, "a");
  assert.equal(received[0].seq, 1);
  assert.deepEqual(received[1], { type: "resize", cols: 100, rows: 30 });
  assert.equal(received[2].type, "input");
  assert.equal(received[2].data, "b\r");
  assert.equal(received[2].seq, 2);
  assert.equal(received[0].writerId, received[2].writerId);
  finishFirst();
  await writer.stop();
});

test("large Unicode pastes preserve characters while bounding input requests", async (t) => {
  const chunks = [];
  let seq = 0;
  let writerId;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.seq, ++seq);
    if (writerId === undefined) writerId = body.writerId;
    assert.equal(body.writerId, writerId);
    chunks.push(body.data);
    return Response.json({ success: true });
  });
  const writer = createTerminalWriter("id", assert.fail);
  const text = "a".repeat(32767) + "\u{1f600}".repeat(40000);
  writer.write(text);
  await wait();
  assert.equal(chunks.join(""), text);
  assert.ok(chunks.every((chunk) => chunk.length <= 65536 && chunk.isWellFormed()));
  await writer.stop();
});

test("a 180 ms RTT no longer quantizes typing into RTT-spaced batches", async (t) => {
  const rtt = 180;
  const interval = 100;
  const startTimes = [];
  const held = [];
  t.mock.method(globalThis, "fetch", async () => {
    const started = performance.now();
    held.push(started);
    await delay(rtt);
    return Response.json({ success: true, at: started });
  });
  const writer = createTerminalWriter("id", assert.fail);
  for (let i = 0; i < 10; i += 1) {
    const before = held.length;
    writer.write(String(i));
    startTimes.push({ sent: performance.now(), started: held.length - before });
    await delay(interval);
  }
  await writer.stop();
  // Every key leaves before the previous response arrives; the old serial chain
  // delayed the median key by ~92 ms and the worst by ~186 ms at these settings.
  assert.ok(startTimes.every((key) => key.started === 1), "each key started immediately on its own request");
  assert.equal(held.length, 10, "no keystrokes were coalesced into RTT batches");
});

test("out-of-order responses deliver input to the PTY in seq order", async (t) => {
  const writers = new Map();
  const pty = [];
  const seqs = [];
  let active = 0;
  let maxActive = 0;
  let n = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.type !== "input") return Response.json({ success: true });
    seqs.push(body.seq);
    active += 1;
    maxActive = Math.max(maxActive, active);
    // Vary the network delay so later seqs arrive ahead of earlier ones.
    await delay([40, 5, 60, 0, 25, 10][n++ % 6]);
    const applied = await orderedTerminalInput(writers, body.writerId, body.seq, body.data, (data) => {
      pty.push(data);
      return true;
    });
    active -= 1;
    return applied ? Response.json({ success: true }) : Response.json({ error: "poisoned" }, { status: 409 });
  });
  const writer = createTerminalWriter("id", assert.fail);
  const text = "echo ordered input\r";
  for (const character of text) writer.write(character);
  for (let tries = 0; tries < 100 && active > 0; tries += 1) await delay(10);
  await writer.stop();
  assert.equal(pty.join(""), text, "the PTY received every keystroke in the typed order");
  assert.deepEqual(seqs, Array.from({ length: seqs.length }, (_, i) => i + 1), "seqs stay contiguous");
  assert.ok(maxActive > 1, `several requests were in flight at once (${maxActive})`);
});

test("a drag's resize storm is coalesced and cannot queue ahead of the next keystroke", async (t) => {
  const rtt = 180;
  const requests = [];
  let keyDelay = null;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    const at = performance.now();
    requests.push({ body, at });
    if (body.type === "input") keyDelay = performance.now() - keySent;
    await delay(rtt);
    return Response.json({ success: true });
  });
  let keySent = 0;
  const writer = createTerminalWriter("id", assert.fail);
  for (let i = 0; i < 20; i += 1) {
    writer.resize(80 + i, 24 + i);
    await delay(16);
  }
  keySent = performance.now();
  writer.write("x");
  for (let tries = 0; tries < 60 && !requests.some(({ body }) => body.type === "resize" && body.cols === 99); tries += 1) await delay(10);
  await writer.stop();
  const resizes = requests.filter(({ body }) => body.type === "resize");
  assert.ok(resizes.length <= 4, `coalesced 20 resizes into ${resizes.length} requests`);
  assert.equal(resizes.at(-1).body.cols, 99, "the final window size is kept");
  assert.equal(resizes.at(-1).body.rows, 43);
  assert.ok(keyDelay !== null && keyDelay < 30, `the keystroke left in ${keyDelay?.toFixed(1)} ms, not behind 20 resizes`);
  assert.equal(requests.filter(({ body }) => body.type === "input").length, 1);
});

test("a poisoned writer stops delivery and never retries input", async (t) => {
  const errors = [];
  let release;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    if (calls === 1) await new Promise((resolve) => { release = resolve; });
    return Response.json({ error: "Terminal input stream broken; reconnect to continue typing" }, { status: 409 });
  });
  const writer = createTerminalWriter("id", (error) => errors.push(error.message));
  writer.write("first");
  for (let i = 0; i < 20; i += 1) writer.write(String(i));
  await wait();
  assert.ok(calls <= 3, `bounded in-flight requests (${calls})`);
  release();
  await writer.stop();
  assert.deepEqual(errors, ["Terminal input stream broken; reconnect to continue typing"]);
  const sent = calls;
  writer.write("third");
  writer.resize(100, 30);
  await wait();
  assert.equal(calls, sent, "no input or resize is sent after failure");
});

test("stop waits for in-flight requests to settle", async (t) => {
  let release;
  t.mock.method(globalThis, "fetch", async () => {
    await new Promise((resolve) => { release = resolve; });
    return Response.json({ success: true });
  });
  const writer = createTerminalWriter("id", assert.fail);
  writer.write("a");
  await wait();
  let settled = false;
  const stopped = writer.stop().then(() => { settled = true; });
  await wait();
  assert.equal(settled, false);
  release();
  await stopped;
  assert.equal(settled, true);
});

test("the terminal keeps xterm's screen-reader mode off, which is what lets an IME commit punctuation", () => {
  const source = readFileSync(new URL("./TerminalPanel.tsx", import.meta.url), "utf8");
  // xterm 6 drops an IME's `insertText` while that mode is on (xtermjs/xterm.js#3679), and a
  // Chinese IME commits its punctuation that way instead of through a composition (#5835).
  assert.match(source, /screenReaderMode: false,/);
  assert.doesNotMatch(source, /screenReaderMode: true/);
});
