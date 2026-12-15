import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");

function makeInner(manager) {
  const listeners = new Set();
  const inner = {
    sessionId: manager.getSessionId(),
    sessionFile: manager.getSessionFile(),
    sessionManager: manager,
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    pendingMessageCount: 0,
    model: undefined,
    systemPrompt: "",
    agent: { state: {} },
    extensionRunner: {},
    getContextUsage: () => undefined,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {},
  };
  inner.emit = (event) => {
    for (const listener of [...listeners]) listener(event);
  };
  return inner;
}

const { isInterruptedTail } = await jiti.import("./interrupted-turn.ts");

function setup(t) {
  const manager = SessionManager.inMemory(process.cwd());
  const inner = makeInner(manager);
  const calls = [];
  inner.sendCustomMessage = async (...args) => {
    calls.push(args);
    inner.emit({ type: "agent_start" });
  };
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.start();
  t.after(() => wrapper.destroy());
  const entryId = manager.appendMessage({ role: "assistant", stopReason: "aborted", content: [] });
  const resume = (id = entryId) => wrapper.send({ type: "resume_turn", entryId: id, message: "ignore me" });
  return { inner, manager, calls, resume };
}

test("only unfinished message tails offer continuation", () => {
  for (const stopReason of ["length", "aborted", "error", "toolUse"]) {
    assert.ok(isInterruptedTail({ role: "assistant", stopReason }));
  }
  for (const role of ["user", "toolResult"]) assert.ok(isInterruptedTail({ role }));
  for (const message of [undefined, { role: "assistant", stopReason: "stop" }, { role: "bashExecution" }]) {
    assert.equal(isInterruptedTail(message), false);
  }
});

test("resume uses hidden server-defined context without replaying the last prompt", async (t) => {
  const { calls, resume, manager } = setup(t);
  manager.appendSessionInfo("renamed");
  await resume();
  assert.equal(calls.length, 1);
  const [[message, options]] = calls;
  assert.equal(message.display, false);
  assert.equal(message.customType, "pi-web:resume");
  assert.match(message.content, /Continue the interrupted task/);
  assert.deepEqual(options, { triggerTurn: true });
});

test("stale views and completed replies cannot start another run", async (t) => {
  const { calls, resume, manager } = setup(t);
  const newer = manager.appendMessage({ role: "user", content: "next" });
  await assert.rejects(resume(), /no longer/);
  const done = manager.appendMessage({ role: "assistant", stopReason: "stop", content: [] });
  await assert.rejects(resume(newer), /no longer/);
  await assert.rejects(resume(done), /no longer/);
  assert.equal(calls.length, 0);
});

test("busy sessions and concurrent clicks never queue a continuation", async (t) => {
  const { inner, resume, calls } = setup(t);
  for (const key of ["isStreaming", "isCompacting", "isRetrying", "pendingMessageCount"]) {
    inner[key] = true;
    await assert.rejects(resume(), /busy/);
    inner[key] = false;
  }
  const start = inner.sendCustomMessage;
  let finish;
  inner.sendCustomMessage = (...args) => new Promise((resolve) => {
    finish = resolve;
    void start(...args);
  });
  await resume();
  try {
    await assert.rejects(resume(), /busy/);
    assert.equal(calls.length, 1);
  } finally {
    finish();
  }
});

test("a rejected resume releases admission for a later attempt", async (t) => {
  const { inner, resume, calls } = setup(t);
  const start = inner.sendCustomMessage;
  inner.sendCustomMessage = async () => { throw new Error("No model"); };
  await assert.rejects(resume(), /No model/);
  inner.sendCustomMessage = start;
  await resume();
  assert.equal(calls.length, 1);
});
