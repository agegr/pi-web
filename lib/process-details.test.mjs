import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { opensInSteps, processDetailsParts, newestThoughtText, streamingPreview, currentRunStep } = await jiti.import("./process-details.ts");
const { getFinalAnswerViews } = await jiti.import("./turn-views.ts");
const { collapsesProcessDetails } = await jiti.import("./message-display.ts");

// The real formatter only needs the keys it is given and the turn duration table.
const t = (key, params = {}) => {
  const text = {
    "chat.message": "message",
    "chat.messages": "messages",
    "chat.toolCall": "tool call",
    "chat.toolCalls": "tool calls",
    "chat.turnDuration": "took {time}",
  }[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ""));
};

test("stopped turns stay in Steps without requiring answer text", () => {
  const stopped = { role: "assistant", stopReason: "aborted", content: [] };
  assert.equal(opensInSteps(stopped), true);
  assert.equal(opensInSteps({ ...stopped, content: [{ type: "text", text: "Partial reply" }] }), true);
});

for (const stopReason of ["error", "length"]) {
  test(`a turn ending in ${stopReason} keeps the notice in chat and the steps in the panel`, () => {
    const interrupted = {
      role: "assistant", stopReason,
      errorMessage: stopReason === "error" ? "Connection error: read ECONNRESET" : undefined,
      content: [{ type: "thinking", thinking: "Checking the result" }],
    };
    const { answer, process } = getFinalAnswerViews(new WeakMap(), interrupted);
    assert.deepEqual(answer.content, []);
    assert.equal(answer.stopReason, stopReason);
    assert.equal(answer.errorMessage, interrupted.errorMessage);
    assert.equal(process.stopReason, undefined);
    assert.equal(process.errorMessage, undefined);
    assert.equal(opensInSteps(answer, interrupted), true);
    assert.equal(collapsesProcessDetails(answer), false, "inline mode still reveals the earlier steps (#906)");
  });
}

test("a tool-use segment cut by a steer keeps its process in Steps", () => {
  const toolUse = {
    role: "assistant",
    stopReason: "toolUse",
    content: [{ type: "toolCall", toolCallId: "t1", toolName: "bash", input: {} }],
  };
  assert.equal(opensInSteps(null, toolUse), true);
  assert.equal(opensInSteps(toolUse), true);
});

test("a missing reply or an empty normal stop alone does not open Steps", () => {
  assert.equal(opensInSteps(null), false);
  assert.equal(opensInSteps(null, { role: "assistant", stopReason: "stop", content: [] }), false);
});

test("a turn's summary reads counts, tool calls, took time and cost in that order", () => {
  assert.deepEqual(processDetailsParts({ messageCount: 1, toolCallCount: 0 }, t), ["1 message"]);
  assert.deepEqual(
    processDetailsParts({ messageCount: 4, toolCallCount: 1, durationMs: 65_000, cost: 0.12345 }, t),
    ["4 messages", "1 tool call", "took 1m 5s", "$0.1235"],
  );
  assert.deepEqual(
    processDetailsParts({ messageCount: 2, toolCallCount: 3, durationMs: 2_000 }, t),
    ["2 messages", "3 tool calls", "took 2s"],
  );
});

test("cost is left out when the caller does not pass one (an open group shows each step's own)", () => {
  const parts = processDetailsParts({ messageCount: 2, toolCallCount: 1, cost: undefined }, t);
  assert.deepEqual(parts, ["2 messages", "1 tool call"]);
});

test("a running turn's thought preview is the newest non-empty thinking block of its run", () => {
  const assistant = (content) => ({ role: "assistant", content });
  const toolResult = { role: "toolResult", content: [{ type: "text", text: "out" }] };
  const messages = [
    { role: "user", content: "prompt" },
    assistant([{ type: "thinking", thinking: "older thought" }, { type: "toolCall", toolCallId: "t1", toolName: "bash", input: {} }]),
    toolResult,
    assistant([{ type: "thinking", thinking: "   " }, { type: "thinking", thinking: "newest thought" }]),
    assistant([{ type: "text", text: "not thinking" }]),
  ];
  assert.equal(newestThoughtText(messages, 1, messages.length), "newest thought");
  assert.equal(newestThoughtText(messages, 1, 2), "older thought");
  assert.equal(newestThoughtText(messages, 1, 4), "newest thought", "whitespace thinking is skipped");
  assert.equal(newestThoughtText(messages, 0, 1), undefined, "a user message has no thought");
  assert.equal(newestThoughtText([], 0, 0), undefined);
});

test("the streaming preview reports words (which end the thought preview) and its newest thought", () => {
  assert.deepEqual(streamingPreview(null), { hasText: false });
  assert.deepEqual(streamingPreview({ content: [{ type: "thinking", thinking: "live thought" }] }), { hasText: false, thought: "live thought" });
  assert.deepEqual(
    streamingPreview({ content: [{ type: "thinking", thinking: "live thought" }, { type: "text", text: "  \n " }] }),
    { hasText: false, thought: "live thought" },
    "blank text has not started the answer",
  );
  assert.deepEqual(
    streamingPreview({ content: [{ type: "thinking", thinking: "live thought" }, { type: "text", text: "The answer" }] }),
    { hasText: true, thought: "live thought" },
  );
  assert.deepEqual(streamingPreview({ content: [{ type: "text", text: "No thinking yet" }] }), { hasText: true, thought: undefined });
});

test("a going run's line names its newest step: running or finished tool call, thought, or working", () => {
  const call = (id, name, input) => ({ type: "toolCall", toolCallId: id, toolName: name, input });
  const bash = { role: "assistant", content: [{ type: "thinking", thinking: "plan" }, call("t1", "bash", { command: "sleep 5; echo hi" })] };
  const read = { role: "assistant", content: [call("t2", "read", { path: "/tmp/a.ts" })] };
  const edit = { role: "assistant", content: [call("t3", "edit", { path: "/tmp/b.ts", oldText: "a", newText: "b" })] };
  const write = { role: "assistant", content: [call("t4", "write", { path: "/tmp/c.ts", content: "x" })] };
  const search = { role: "assistant", content: [call("t5", "grep", { pattern: "TODO" })] };
  const other = { role: "assistant", content: [call("t6", "web_search", { query: "pi web" })] };
  const thought = { role: "assistant", content: [{ type: "thinking", thinking: "still thinking" }] };
  const toolResult = { role: "toolResult", toolCallId: "t1", toolName: "bash", content: [] };

  assert.deepEqual(currentRunStep([bash], 0, 1, new Set(["t1"])), { key: "chat.stepRunning", detail: "sleep 5; echo hi" });
  assert.deepEqual(currentRunStep([bash, toolResult], 0, 2, new Set()), { key: "chat.stepRan", detail: "sleep 5; echo hi" });
  assert.deepEqual(currentRunStep([read], 0, 1), { key: "chat.stepRead", detail: "/tmp/a.ts" });
  assert.deepEqual(currentRunStep([edit], 0, 1, new Set(["t3"])), { key: "chat.stepEditing", detail: "/tmp/b.ts" });
  assert.deepEqual(currentRunStep([write], 0, 1), { key: "chat.stepWrote", detail: "/tmp/c.ts" });
  assert.deepEqual(currentRunStep([search], 0, 1), { key: "chat.stepSearched", detail: "TODO" });
  assert.deepEqual(currentRunStep([other], 0, 1, new Set(["t6"])), { key: "chat.stepRunning", detail: "web_search pi web" });
  assert.deepEqual(currentRunStep([thought], 0, 1), { key: "chat.stepThought" });
  assert.deepEqual(currentRunStep([], 0, 0), { key: "chat.stepWorking" });
  assert.deepEqual(currentRunStep([{ role: "user", content: "hi" }], 0, 1), { key: "chat.stepWorking" });
});

test("the summary keeps the native duration between calls and cost, including hours", () => {
  assert.deepEqual(processDetailsParts({ messageCount: 3, toolCallCount: 2, durationMs: 3_725_000, cost: 0.1 }, t),
    ["3 messages", "2 tool calls", "took 1h 2m 5s", "$0.1000"]);
});
