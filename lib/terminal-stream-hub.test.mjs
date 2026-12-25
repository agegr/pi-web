import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) } });
const { GET, POST } = await jiti.import("../app/api/terminal/events/route.ts");
const { closeAllTerminalStreams, getTerminalStream } = await jiti.import("./terminal-stream-hub.ts");
const { listPageStreams } = await jiti.import("./page-stream-registry.ts");

function installFakeTerminal(t, id, { backlog = "", offset = backlog.length, exited = false, exitCode = null } = {}) {
  globalThis.__piWebTerminals ??= new Map();
  const record = {
    pty: { pid: 1000, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} },
    cwd: process.cwd(),
    listeners: new Set(),
    backlog,
    offset,
    exited,
    exitCode,
    cleanupTimer: null,
    cleanupAt: null,
  };
  globalThis.__piWebTerminals.set(id, record);
  t.after(() => {
    if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
    globalThis.__piWebTerminals?.delete(id);
  });
  return {
    record,
    emit(event) {
      for (const listener of [...record.listeners]) listener(event);
    },
  };
}

async function createSseReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];
  const nextEvent = async () => {
    while (events.length === 0) {
      const { value, done } = await reader.read();
      if (done) return null;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
        if (dataLine) events.push(JSON.parse(dataLine.slice(6)));
      }
    }
    return events.shift();
  };
  return { reader, nextEvent };
}

test("multiplexes 10 terminals over a single SSE connection, routes events, and releases on cancel", async (t) => {
  const terminals = Array.from({ length: 10 }, (_, i) => {
    const id = `term-${i}`;
    return { id, ...installFakeTerminal(t, id, { backlog: `hello-${i}\r\n` }) };
  });

  const beforeStreams = listPageStreams().length;
  const response = await GET(new Request("http://localhost/api/terminal/events?holder=page-mux-1"));
  assert.equal(response.status, 200);
  assert.equal(listPageStreams().length, beforeStreams + 1, "only one page stream registered for all 10 terminals");

  const { reader, nextEvent } = await createSseReader(response);
  t.after(async () => { await reader.cancel().catch(() => {}); });

  const ready = await nextEvent();
  assert.equal(ready.type, "ready");
  assert.ok(typeof ready.stream === "string" && ready.stream.length > 0);
  assert.ok(getTerminalStream(ready.stream));

  const subRes = await POST(new Request("http://localhost/api/terminal/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      stream: ready.stream,
      subscribe: terminals.map(({ id }, i) => (i === 0 ? { id, after: 6 } : { id })),
    }),
  }));
  assert.equal(subRes.status, 200);
  assert.deepEqual(await subRes.json(), { subscribed: terminals.map((item) => item.id), missing: [] });

  const replays = [];
  for (let i = 0; i < 10; i += 1) replays.push(await nextEvent());
  assert.equal(replays[0].id, "term-0");
  assert.equal(replays[0].data, "0\r\n");
  assert.equal(replays[0].reset, false);
  assert.equal(replays[9].id, "term-9");
  assert.equal(replays[9].data, "hello-9\r\n");
  assert.equal(replays[9].reset, true);

  // Live output on one terminal arrives tagged with its id.
  terminals[7].record.backlog += "live-7";
  terminals[7].record.offset += 6;
  terminals[7].emit({ type: "output", data: "live-7", offset: terminals[7].record.offset });
  const live = await nextEvent();
  assert.deepEqual(live, { type: "output", id: "term-7", data: "live-7", offset: terminals[7].record.offset });

  // Unsubscribing one terminal detaches only that terminal.
  const unsubRes = await POST(new Request("http://localhost/api/terminal/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stream: ready.stream, unsubscribe: ["term-3"] }),
  }));
  assert.equal(unsubRes.status, 200);
  assert.equal(terminals[3].record.listeners.size, 0);
  assert.ok(terminals[3].record.cleanupTimer);
  assert.equal(terminals[7].record.listeners.size, 1);

  // Cancelling the shared stream detaches every remaining terminal and releases the page stream.
  await reader.cancel();
  for (const { record } of terminals) assert.equal(record.listeners.size, 0);
  assert.equal(getTerminalStream(ready.stream), undefined);
  assert.equal(listPageStreams().length, beforeStreams);

  const stalePost = await POST(new Request("http://localhost/api/terminal/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stream: ready.stream, subscribe: [{ id: "term-0" }] }),
  }));
  assert.equal(stalePost.status, 404);
});

test("exited and missing terminals detach individually without closing the shared stream", async (t) => {
  const alive = installFakeTerminal(t, "alive-1", { backlog: "ok" });
  const exited = installFakeTerminal(t, "exited-1", { backlog: "bye", exited: true, exitCode: 7 });

  const response = await GET(new Request("http://localhost/api/terminal/events?holder=page-mux-2"));
  const { reader, nextEvent } = await createSseReader(response);
  t.after(async () => { await reader.cancel().catch(() => {}); });

  const ready = await nextEvent();
  const res = await POST(new Request("http://localhost/api/terminal/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      stream: ready.stream,
      subscribe: [{ id: "alive-1" }, { id: "exited-1" }, { id: "missing-1" }],
    }),
  }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { subscribed: ["alive-1", "exited-1"], missing: ["missing-1"] });

  assert.deepEqual(await nextEvent(), { type: "output", id: "alive-1", data: "ok", offset: 2, reset: true });
  assert.deepEqual(await nextEvent(), { type: "output", id: "exited-1", data: "bye", offset: 3, reset: true });
  assert.deepEqual(await nextEvent(), { type: "exit", id: "exited-1", exitCode: 7 });
  assert.deepEqual(await nextEvent(), { type: "missing", id: "missing-1" });

  assert.equal(exited.record.listeners.size, 0, "exited terminal detached");
  assert.equal(alive.record.listeners.size, 1, "alive terminal remains attached");

  alive.emit({ type: "output", data: "!", offset: 3 });
  assert.deepEqual(await nextEvent(), { type: "output", id: "alive-1", data: "!", offset: 3 });

  // Closing on shutdown tears down active streams and detaches remaining listeners.
  closeAllTerminalStreams(new Error("shutdown"));
  assert.equal(alive.record.listeners.size, 0);
  assert.equal(getTerminalStream(ready.stream), undefined);
});
