import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { toolOutputDelta, ToolOutputDecoder, ToolOutputEncoder } = await jiti.import("./tool-output-delta.ts");
const { createAgentEventStream, TOOL_UPDATE_COALESCE_MS } = await jiti.import("./agent-event-stream.ts");
const { AgentEventConnection } = await jiti.import("./agent-event-connection.ts");

function update(text, id = "call-1", details = undefined) {
  return {
    type: "tool_execution_update",
    toolCallId: id,
    toolName: "bash",
    partialResult: { content: [{ type: "text", text }], details },
  };
}

function apply(previous, delta) {
  return previous.slice(delta.start, delta.end) + delta.append;
}

const lines = (from, to) => Array.from({ length: to - from }, (_, i) => `line ${from + i}: compiled module ${(from + i) * 7919}\n`).join("");

test("growing output is its new end, and a window that moved also drops its start", () => {
  const grown = toolOutputDelta(lines(0, 100), lines(0, 103));
  assert.deepEqual(grown, { start: 0, end: lines(0, 100).length, append: lines(100, 103) });

  const moved = toolOutputDelta(lines(0, 1000), lines(20, 1003));
  assert.deepEqual(moved, { start: lines(0, 20).length, end: lines(0, 1000).length, append: lines(1000, 1003) });

  // A line drawn over: what follows the last common character is sent again.
  const before = `${lines(0, 100)}progress 10%`;
  const after = `${lines(0, 100)}progress 20%`;
  const redrawn = toolOutputDelta(before, after);
  assert.equal(redrawn.append, "20%");
  assert.equal(apply(before, redrawn), after);
});

test("output with little in common goes whole", () => {
  assert.equal(toolOutputDelta(lines(0, 100), lines(500, 600)), null);
  assert.equal(toolOutputDelta("", "first"), null);
  assert.equal(toolOutputDelta("something", ""), null);
});

test("output that repeats itself is still exact, and quick", () => {
  const cases = [
    ["a".repeat(50_000), `${"a".repeat(49_000)}b`],
    [".\n".repeat(25_000), `${".\n".repeat(24_990)}done\n`],
    ["ab".repeat(25_000), "ba".repeat(25_000)],
  ];
  const started = performance.now();
  for (const [previous, next] of cases) {
    const delta = toolOutputDelta(previous, next);
    if (delta) assert.equal(apply(previous, delta), next);
  }
  assert.ok(performance.now() - started < 500);
});

test("the page rebuilds every update, dropped ones, half emoji and other content included", () => {
  let seed = 5;
  const next = (count) => (seed = (seed * 48271) % 2147483647) % count;
  const pieces = ["compiled ok\n", "\u{1F600}", "warning: \u4e2d\u6587\n", "\r 50%", "x".repeat(300), "\n", "a b c d e f\n"];
  const server = new ToolOutputEncoder();
  const page = new ToolOutputDecoder();
  const outputs = { a: "", b: "" };
  let deltas = 0;
  for (let round = 0; round < 4_000; round += 1) {
    const id = next(3) ? "a" : "b";
    if (next(200) === 0) {
      const end = next(2) ? { type: "tool_execution_end", toolCallId: id, toolName: "bash" } : { type: "agent_end" };
      server.settle(end);
      assert.deepEqual(page.decode(end), end);
      outputs[id] = "";
      continue;
    }
    // A tail of so many UTF-16 units may start inside an emoji.
    for (let count = next(6); count >= 0; count -= 1) outputs[id] += pieces[next(pieces.length)];
    outputs[id] = outputs[id].slice(-3_000);
    const sent = next(50)
      ? update(outputs[id], id, { round })
      : { ...update("", id), partialResult: { content: [{ type: "image", data: "AA==", mimeType: "image/png" }] } };
    const wire = server.encode(sent);
    if (!next(5)) continue; // the stream was behind: this update never left
    server.note(sent);
    if (wire.outputDelta) deltas += 1;
    assert.deepEqual(page.decode(JSON.parse(JSON.stringify(wire))), JSON.parse(JSON.stringify(sent)));
  }
  assert.ok(deltas > 1_000, `${deltas} deltas`);
});

/** Runs updates through a real stream into the page's connection. */
async function relay(t, updates, options) {
  let listener;
  const abort = new AbortController();
  t.after(() => abort.abort());
  const reader = createAgentEventStream(new Request("http://localhost/events", { signal: abort.signal }), "s", Promise.resolve({
    isStreaming: true,
    isAlive: () => true,
    onEvent(callback) { listener = callback; return () => {}; },
  }), undefined, options).getReader();
  const source = { readyState: 1, onmessage: null, onerror: null, close() {} };
  const received = [];
  const connection = new AgentEventConnection({
    createSource: () => source,
    onEvent: (event) => received.push(event),
    shouldMaintain: () => true,
    readinessTimeoutMs: 1_000,
    reconnectDelayMs: 1_000,
  });
  void connection.ensureConnected("s");
  t.after(() => connection.close());
  let bytes = 0;
  const wire = [];
  const pump = async () => {
    const { value } = await reader.read();
    bytes += value.length;
    const text = new TextDecoder().decode(value);
    if (!text.startsWith("data: ")) return;
    wire.push(JSON.parse(text.slice(6)));
    source.onmessage({ data: text.slice(6) });
  };
  await pump(); // transport
  await pump(); // connected
  for (const item of updates) {
    listener({ ...item, args: {} });
    await new Promise((resolve) => setTimeout(resolve, TOOL_UPDATE_COALESCE_MS + 10));
    await pump();
  }
  return { bytes, wire, received: received.slice(1) };
}

test("a stream sends changes only to a page that asks, which sees whole updates either way", async (t) => {
  const updates = [0, 1, 2, 3].map((step) => update(lines(step * 5, 1_000 + step * 5)));
  const [whole, changes] = await Promise.all([relay(t, updates), relay(t, updates, { outputDeltas: true })]);
  assert.deepEqual(whole.received, JSON.parse(JSON.stringify(updates)));
  assert.deepEqual(changes.received, whole.received);
  assert.ok(whole.wire.every((event) => event.outputDelta === undefined));
  assert.deepEqual(changes.wire.slice(2).map((event) => [event.partialResult.content, event.outputDelta.append]), [
    [[], lines(1_000, 1_005)],
    [[], lines(1_005, 1_010)],
    [[], lines(1_010, 1_015)],
  ]);
  assert.ok(changes.bytes < whole.bytes * 0.3, `${changes.bytes} of ${whole.bytes} bytes`);
});
