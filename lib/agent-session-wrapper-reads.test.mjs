import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

// Nothing here starts an SDK session; keep the agent dir out of ~/.pi.
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const testAgentDir = await mkdtemp(join(tmpdir(), "pi-web-wrapper-reads-agent-"));
process.env.PI_CODING_AGENT_DIR = testAgentDir;
after(async () => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  await rm(testAgentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

/** A wrapper over a real in-memory session of `length` entries; `inner.emit()` plays pi's events. */
function makeWrapper(t, length) {
  const sessionManager = SessionManager.inMemory("/tmp");
  for (let i = 0; i < length; i++) {
    sessionManager.appendMessage(i % 2
      ? { role: "assistant", content: [{ type: "text", text: "a" }], stopReason: "stop", timestamp: 1 }
      : { role: "user", content: `q${i}`, timestamp: 1 });
  }
  let listener;
  const inner = {
    sessionId: "reads",
    isBashRunning: false,
    isStreaming: false,
    extensionRunner: {},
    sessionManager,
    systemPrompt: "",
    model: { id: "m", provider: "p", contextWindow: 1000 },
    agent: { state: {} },
    contextUsageReads: 0,
    getContextUsage() {
      inner.contextUsageReads++;
      return { tokens: 10, contextWindow: 1000, percent: 1 };
    },
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    subscribe(callback) {
      listener = callback;
      return () => {};
    },
    emit: (event) => listener(event),
    dispose() {},
  };
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.start();
  t.after(() => wrapper.destroy());
  return { inner, wrapper, sessionManager };
}

test("get_state asks pi for context usage once per state of the session and of the model whose limits apply", async (t) => {
  const { inner, wrapper, sessionManager } = makeWrapper(t, 10);
  const read = async () => (await wrapper.send({ type: "get_state" })).contextUsage;

  assert.deepEqual(await read(), { percent: 1, contextWindow: 1000, tokens: 10 });
  await read();
  await read();
  assert.equal(inner.contextUsageReads, 1, "polls of an unchanged session share one estimate");

  sessionManager.appendMessage({ role: "user", content: "more", timestamp: 1 });
  await read();
  assert.equal(inner.contextUsageReads, 2);

  sessionManager.branch(sessionManager.getEntries()[3].id);
  await read();
  assert.equal(inner.contextUsageReads, 3, "another leaf is another context");

  inner.model.contextWindow = 2000;
  await read();
  assert.equal(inner.contextUsageReads, 4);

  inner.routedModel = { model: { id: "routed", provider: "p", contextWindow: 500 } };
  await read();
  await read();
  assert.equal(inner.contextUsageReads, 5);
});

test("a delivered user message's entry is found from the leaf, not by walking the whole branch", async (t) => {
  const { inner, wrapper, sessionManager } = makeWrapper(t, 5000);
  const events = [];
  wrapper.onEvent((event) => events.push(event));
  sessionManager.getBranch = () => assert.fail("the whole branch is not read");
  let lookups = 0;
  const getEntry = sessionManager.getEntry.bind(sessionManager);
  sessionManager.getEntry = (id) => {
    lookups++;
    return getEntry(id);
  };

  // pi emits message_end, then appends that very message in the same step.
  const message = { role: "user", content: "steer", timestamp: 42 };
  inner.emit({ type: "message_start", message });
  inner.emit({ type: "message_end", message });
  const entryId = sessionManager.appendMessage(message);
  await Promise.resolve();

  assert.deepEqual(events.find((event) => event.type === "user_message_entry"), { type: "user_message_entry", entryId, timestamp: 42 });
  assert.equal(lookups, 0);
});
