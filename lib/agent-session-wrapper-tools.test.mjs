import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

// Nothing here starts an SDK session; keep the agent dir out of ~/.pi.
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const testAgentDir = await mkdtemp(join(tmpdir(), "pi-web-wrapper-tools-agent-"));
process.env.PI_CODING_AGENT_DIR = testAgentDir;
after(async () => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  await rm(testAgentDir, { recursive: true, force: true });
});

const { AgentSessionWrapper } = await createJiti(import.meta.url, { interopDefault: true }).import("./rpc-manager.ts");

function makeInner() {
  let listener;
  const inner = {
    sessionId: "child-tools",
    sessionFile: "/tmp/child-tools.jsonl",
    isStreaming: false,
    isBashRunning: false,
    isCompacting: false,
    pendingMessageCount: 0,
    extensionRunner: {},
    sessionManager: {
      getEntries: () => [],
      getCwd: () => "/tmp",
      getSessionFile: () => "/tmp/child-tools.jsonl",
      getSessionName: () => undefined,
    },
    agent: {
      state: { tools: [], thinkingLevel: undefined },
      toolExecution: "parallel",
      signal: undefined,
    },
    getActiveToolNames: () => [],
    subscribe(callback) {
      listener = callback;
      return () => {};
    },
    dispose() {},
  };
  return { inner, emit: (event) => listener(event) };
}

test("active tool executions are the top-level calls that actually started", (t) => {
  const { inner, emit } = makeInner();
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.start();
  t.after(() => wrapper.destroy());

  // Two parallel calls are requested, but only call-a has emitted tool_execution_start.
  emit({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "call-a", name: "read", arguments: { path: "a.ts" } },
        { type: "toolCall", id: "call-b", name: "read", arguments: { path: "b.ts" } },
      ],
      stopReason: "toolUse",
    },
  });
  assert.deepEqual(wrapper.getActiveToolExecutions(), []);

  emit({ type: "tool_execution_start", toolCallId: "call-a", toolName: "read", args: { path: "a.ts" } });
  const active = wrapper.getActiveToolExecutions();
  assert.equal(active.length, 1);
  assert.equal(active[0].toolName, "read");
  assert.deepEqual(active[0].args, { path: "a.ts" });
  assert.ok(Number.isFinite(active[0].elapsedMs) && active[0].elapsedMs >= 0);
  // Reading twice changes nothing.
  assert.deepEqual(wrapper.getActiveToolExecutions(), active);

  emit({ type: "tool_execution_start", toolCallId: "call-b", toolName: "read", args: { path: "b.ts" } });
  // A nested call (codemode script) belongs to its parent card and is not listed separately.
  emit({
    type: "tool_execution_start",
    toolCallId: "call-a/0",
    toolName: "echo",
    args: { text: "nested" },
    parentToolCallId: "call-a",
  });
  assert.deepEqual(wrapper.getActiveToolExecutions().map((tool) => tool.toolName), ["read", "read"]);

  emit({ type: "tool_execution_end", toolCallId: "call-a", toolName: "read", result: { content: [] }, isError: false });
  const remaining = wrapper.getActiveToolExecutions();
  assert.equal(remaining.length, 1);
  assert.deepEqual(remaining[0].args, { path: "b.ts" });

  emit({ type: "agent_end", messages: [] });
  assert.deepEqual(wrapper.getActiveToolExecutions(), []);
});
