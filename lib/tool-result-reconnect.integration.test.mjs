import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createAgentSession, createReadTool, SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { agentEventStreamUrl, toClientAgentEvent, toolResultFromExecutionEnd } = await jiti.import("./agent-event-wire.ts");
const { applyToolClockEvent, NO_TOOL_CLOCKS } = await jiti.import("./tool-clock.ts");

test("a reconnect recovers only the requested results already committed on the current branch", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-reconnect-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manager = SessionManager.inMemory(dir);
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, sessionManager: manager });
  const wrapper = new AgentSessionWrapper(session);
  t.after(() => wrapper.shutdown());
  wrapper.start();

  const read = createReadTool(fileURLToPath(new URL(".", import.meta.url)));
  async function recordRead(path) {
    const toolCallId = `${randomUUID()}|${randomUUID()}`;
    const start = performance.now();
    const result = await read.execute(toolCallId, { path, limit: 4 }, new AbortController().signal);
    const message = {
      role: "toolResult", toolName: read.name, toolCallId, ...result,
      timestamp: Date.now(), durationMs: performance.now() - start, isError: false,
    };
    manager.appendMessage(message);
    return message;
  }
  const seen = await recordRead("tool-clock.ts");
  const forkPoint = manager.getLeafId();
  const otherBranch = await recordRead("session-reader.ts");
  manager.branch(forkPoint);
  const missed = await recordRead("agent-event-wire.ts");
  const before = manager.getEntries().length;

  function replay(ids) {
    const results = [];
    const unsubscribe = wrapper.onEvent((event) => {
      if (event.type === "tool_execution_end") results.push(toolResultFromExecutionEnd(toClientAgentEvent(event)));
    }, ids);
    unsubscribe();
    return results;
  }
  assert.deepEqual(replay(), [], "ordinary opens need no result bodies");
  // A parallel sibling's output reached the page. The other call still had a
  // running clock when the connection dropped, before its result was sent.
  const ended = applyToolClockEvent(NO_TOOL_CLOCKS, { ...seen, type: "tool_execution_end" }, performance.now());
  const toolClocks = applyToolClockEvent(ended, { ...missed, type: "tool_execution_start" }, performance.now());
  const activeToolResults = new Map([[seen.toolCallId, seen]]);
  const path = agentEventStreamUrl(session.sessionId, randomUUID(), { toolClocks, activeToolResults });
  const pending = new URL(path, "http://localhost").searchParams.getAll("pendingTool");
  assert.deepEqual(pending, [missed.toolCallId]);
  const recovered = replay([...pending, otherBranch.toolCallId, missed.toolCallId]);
  assert.deepEqual(recovered.map((r) => r.toolCallId), [missed.toolCallId]);
  assert.deepEqual(recovered[0].content, missed.content);
  assert.equal(recovered[0].durationMs, missed.durationMs);
  assert.equal(Object.hasOwn(recovered[0], "structuredContent"), false);
  assert.equal(manager.getEntries().length, before, "a display replay appends nothing");
});
