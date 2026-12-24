import assert from "node:assert/strict";
import test from "node:test";
import { deferred, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// The context meter (the hook's contextUsage) and the live active time follow the
// status reads (GET /api/agent/[id]?systemPrompt=0): one after each completed
// assistant message, one on every stream connection, and the running-state
// reconciliation's poll. The rendered hook's status reads wait here until a test
// answers them, so their order can be played out.

const stats = {
  userMessages: 1, assistantMessages: 0, toolCalls: 0, toolResults: 0, totalMessages: 1,
  tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 }, cost: 0,
};
const usage = (tokens) => ({ percent: tokens / 100, contextWindow: 10_000, tokens });
const assistant = (text) => ({ role: "assistant", content: [{ type: "text", text }] });

/** Session "a" with a run under way (its mount's state read says it streams), every status read answered. */
async function setup(t) {
  const reads = [];
  const session = await renderSession(t, {
    session: { id: "a", cwd: "/project", path: "/a.jsonl", name: "a" },
    server: {
      read: (sid) => sessionRead(sid, { stats }),
      state: () => ({ running: true, state: { isStreaming: true, isPromptRunning: false } }),
      status: (sid, url) => {
        const read = deferred();
        reads.push({ url, ...read });
        return read.promise;
      },
    },
  });
  const { hook, step } = session;
  // The stream's connection read it on mount: nothing to show.
  for (const read of reads.splice(0)) read.resolve({ running: true, state: { isStreaming: true } });
  await step();
  assert.equal(hook.result.agentRunning, true);
  assert.equal(hook.result.contextUsage, null);
  const reply = async (index, contextUsage, busy = true, totalActiveMs) => {
    reads[index].resolve({ running: busy, state: { contextUsage, totalActiveMs, isStreaming: busy, isPromptRunning: busy } });
    await step();
  };
  const fail = async (index, error) => {
    if (error) reads[index].reject(error);
    else reads[index].resolve(new Response("Unavailable", { status: 503 }));
    await step();
  };
  // The reconciliation's poll, as the network comes back.
  const poll = async () => { window.dispatchEvent(new Event("online")); await step(); };
  // A completed assistant message reads usage at once.
  const refresh = async () => session.emit({ type: "message_end", message: assistant("done") });
  return { ...session, reads, reply, fail, poll, refresh, usage: () => hook.result.contextUsage };
}

test("a busy reconciliation refreshes context usage without settling the run", async (t) => {
  const state = await setup(t);
  await state.poll();
  await state.reply(0, usage(100));
  assert.deepEqual(state.usage(), usage(100));
  assert.equal(state.hook.result.agentRunning, true);
  // Status reads leave out the system prompt, nearly all of the state (#1302).
  assert.equal(state.reads[0].url, "/api/agent/a?systemPrompt=0");
});

test("a usage read also carries the live active time, keyed to its session", async (t) => {
  const state = await setup(t);
  await state.poll();
  await state.reply(0, usage(100), true, 112_900_000);
  assert.equal(state.hook.result.sessionStats.sessionId, "a");
  assert.equal(state.hook.result.sessionStats.totalActiveMs, 112_900_000);
  // A read without the field leaves the last value alone.
  await state.refresh();
  await state.reply(1, usage(200));
  assert.deepEqual(state.usage(), usage(200));
  assert.equal(state.hook.result.sessionStats.totalActiveMs, 112_900_000);
});

test("a newer assistant usage read wins over a delayed poll", async (t) => {
  const state = await setup(t);
  await state.poll();
  await state.refresh();
  await state.reply(1, usage(200));
  await state.reply(0, usage(100));
  assert.deepEqual(state.usage(), usage(200));
});

test("a failed newer read does not discard an older poll's usage", async (t) => {
  const state = await setup(t);
  await state.poll();
  await state.refresh();
  await state.fail(1);
  await state.reply(0, usage(100));
  assert.deepEqual(state.usage(), usage(100));
});

test("usage replies from an old run, another session or an unmounted hook are ignored", async (t) => {
  for (const [name, invalidate] of [
    // The run ends and the next prompt starts its own.
    ["an old run", async (state) => {
      state.server.status = () => ({ running: false });
      await state.emit({ type: "agent_settled" });
      assert.equal(state.hook.result.agentRunning, false);
      await state.hook.result.handleSend("next");
      await state.step();
      assert.equal(state.hook.result.agentRunning, true);
    }],
    // A tool change rebuilds the session under a new id.
    ["another session", async (state) => {
      state.server.commands.set_tools = () => ({ sessionId: "b" });
      state.server.commands.get_state = () => ({});
      await state.hook.result.handleToolPresetChange("default");
      await state.step();
    }],
    ["an unmounted hook", async (state) => { state.unmount(); }],
    // StrictMode's second mount: reads started before it are stale.
    ["a remount", async (state) => {
      state.server.read = () => new Promise(() => {});
      state.hook.remount();
    }],
  ]) {
    const state = await setup(t);
    await state.refresh();
    const pending = state.reads.length - 1;
    await invalidate(state);
    await state.reply(pending, usage(100));
    assert.equal(state.usage(), null, name);
    await state.teardown();
  }
});

test("failed reads preserve usage and a subsequent read can recover", async (t) => {
  const state = await setup(t);
  await state.refresh();
  await state.reply(0, usage(50));
  await state.refresh();
  await state.fail(1);
  await state.refresh();
  await state.fail(2, new TypeError("offline"));
  assert.deepEqual(state.usage(), usage(50));
  await state.refresh();
  await state.reply(3, null);
  assert.equal(state.usage(), null);
});

test("only completed assistant messages trigger an immediate usage read", async (t) => {
  const state = await setup(t);
  for (const message of [
    assistant("done"),
    { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [] },
    { role: "user", content: "steer" },
    { role: "system", content: [] },
  ]) {
    const before = state.reads.length;
    await state.emit({ type: "message_end", message });
    assert.equal(state.reads.length - before, message.role === "assistant" ? 1 : 0, message.role);
  }
  assert.deepEqual(state.reads.map((read) => read.url), ["/api/agent/a?systemPrompt=0"]);
});

test("a finished compaction reads usage: what it left is unknown until the next reply", async (t) => {
  const state = await setup(t);
  await state.refresh();
  await state.reply(0, usage(9_000));
  assert.deepEqual(state.usage(), usage(9_000));

  await state.emit({ type: "compaction_start", reason: "manual" }, { type: "compaction_end", reason: "manual", result: { summary: "short", tokensBefore: 9_000 } });
  assert.equal(state.reads.length, 2);
  // What pi answers until an assistant replies after the compaction.
  const unknown = { percent: null, contextWindow: 10_000, tokens: null };
  await state.reply(1, unknown);
  assert.deepEqual(state.usage(), unknown);

  // A failed or cancelled one left the context as it was.
  await state.emit({ type: "compaction_end", reason: "manual", errorMessage: "Compaction failed: offline" });
  await state.emit({ type: "compaction_end", reason: "manual", aborted: true });
  assert.equal(state.reads.length, 2);
});

test("each event stream connection reads usage, since connecting resumes an idle-reaped session", async (t) => {
  const state = await setup(t);
  for (const isStreaming of [false, true]) {
    const before = state.reads.length;
    await state.emit({ type: "connected", sessionId: "a", isStreaming });
    assert.deepEqual(state.reads.slice(before).map((read) => read.url), ["/api/agent/a?systemPrompt=0"], String(isStreaming));
  }
  await state.teardown();

  // A fresh composer has no session to read yet. It holds no stream before it has
  // one either, so the event goes to the hook's own handler.
  const fresh = await renderSession(t, { session: null });
  fresh.hook.result.handleAgentEventRef.current({ type: "connected", sessionId: "pending", isStreaming: false });
  await fresh.step();
  assert.deepEqual(fresh.requests.filter((request) => request.url.startsWith("/api/agent/") && !request.command), []);
});

// A stored session whose model is gone (pi falls back to another) and whose saved level is off. The
// mount's state read finds no runtime: opening the stream is what resumes the session, so the
// `connected` read is the first to see what pi runs (#2197).
async function resumed(t) {
  const reads = [];
  const session = await renderSession(t, {
    connect: false,
    server: {
      read: (sid) => sessionRead(sid, { context: { model: { provider: "retired", modelId: "old" }, thinkingLevel: "off" } }),
      status: (sid, url) => {
        const read = deferred();
        reads.push({ url, ...read });
        return read.promise;
      },
      commands: { set_model: (command) => ({ provider: command.provider, id: command.modelId }) },
    },
  });
  const connect = () => session.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  const reply = async (index, body) => { reads[index].resolve(body); await session.step(); };
  const live = (model, thinkingLevel = "off") => ({ running: true, state: { model: { provider: "mock", id: model }, thinkingLevel } });
  const shown = () => {
    const { displayModel, thinkingLevel } = session.hook.result;
    return `${displayModel ? `${displayModel.provider}/${displayModel.modelId}` : null} ${thinkingLevel}`;
  };
  return { ...session, reads, connect, reply, live, shown };
}

test("the stream's connected read shows the model and level a resumed session runs on (#2197)", async (t) => {
  const state = await resumed(t);
  assert.equal(state.shown(), "retired/old auto");
  await state.connect();
  await state.reply(0, state.live("fallback"));
  assert.equal(state.shown(), "mock/fallback off");
  // A reply without a runtime knows no model: it leaves the one shown.
  await state.connect();
  await state.reply(1, { running: false });
  assert.equal(state.shown(), "mock/fallback off");
});

test("a connected read older than another, or than a pick, leaves the model and level alone", async (t) => {
  const state = await resumed(t);
  await state.connect();
  await state.connect();
  await state.reply(1, state.live("newer", "low"));
  await state.reply(0, state.live("older", "high"));
  assert.equal(state.shown(), "mock/newer low");

  // A level and a model picked while a read is out: the read may predate them on the server.
  await state.connect();
  await state.hook.result.handleThinkingLevelChange("high");
  await state.step();
  await state.reply(2, state.live("newer", "low"));
  assert.equal(state.shown(), "mock/newer high");
  await state.connect();
  await state.hook.result.handleModelChange("mock", "picked");
  await state.step();
  await state.reply(3, state.live("newer", "high"));
  assert.equal(state.shown(), "mock/picked high");
});
