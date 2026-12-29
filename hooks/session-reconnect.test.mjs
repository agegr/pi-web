import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, jiti, refusal, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

const { getSessionViewSnapshot } = await jiti.import("@/lib/session-view-cache");

function history(id) {
  return sessionRead("s1", {
    snapshotRevision: id,
    context: { messages: [{ role: "user", content: id, timestamp: 1 }], entryIds: [id] },
  });
}

async function reconnect(env) {
  env.open()[0].onerror({});
  await env.tick(1_000);
  await env.emit({ type: "connected", sessionId: "s1", isStreaming: false });
}

for (const status of [200, 404, 500]) {
  test(`a late mount response (${status}) cannot replace the history a reconnect restored`, async (t) => {
    const mount = deferred();
    const env = await renderSession(t, { server: { read: () => mount.promise } });
    env.server.read = () => history("new");
    await reconnect(env);
    assert.deepEqual(env.hook.result.entryIds, ["new"]);

    mount.resolve(status === 200 ? history("old") : refusal("late", status));
    await env.step();
    assert.equal(env.hook.result.loading, false);
    assert.equal(env.hook.result.error, null);
    assert.deepEqual(env.hook.result.entryIds, ["new"]);
    assert.deepEqual(getSessionViewSnapshot("s1").entryIds, ["new"]);
  });
}

test("a reconnect shows the recovered history without waiting for a stalled mount", async (t) => {
  const mount = deferred();
  const env = await renderSession(t, { server: { read: () => mount.promise } });
  assert.equal(env.hook.result.loading, true);
  env.server.read = () => history("new");
  await reconnect(env);
  assert.deepEqual(env.hook.result.entryIds, ["new"]);
  assert.equal(env.hook.result.loading, false);
});

test("a failed reconnect read still lets the mount supply the history", async (t) => {
  const mount = deferred();
  const env = await renderSession(t, { server: { read: () => mount.promise } });
  env.server.read = () => refusal("unavailable", 500);
  await reconnect(env);
  mount.resolve(history("only"));
  await env.step();
  assert.deepEqual(env.hook.result.entryIds, ["only"]);
  assert.equal(env.hook.result.error, null);
});

test("a late mount state cannot restart a run the reconnect found idle", async (t) => {
  const mount = deferred();
  const env = await renderSession(t, { server: { state: () => mount.promise } });
  env.server.state = () => ({ running: false });
  await reconnect(env);
  mount.resolve({ running: true, state: { isStreaming: true } });
  await env.step();
  assert.equal(env.hook.result.agentRunning, false);
});

const running = { running: true, state: { isStreaming: true, systemPrompt: "prompt", queuedMessages: { steering: ["later"], followUp: [] } } };

for (const late of ["history", "state"]) {
  test(`a newer read of the history alone does not cost the chat the mount's state (late ${late})`, async (t) => {
    const reply = deferred();
    const env = await renderSession(t, {
      connect: false,
      server: late === "state"
        ? { read: () => history("old"), state: () => reply.promise }
        : { read: () => reply.promise, state: () => running },
    });
    env.server.read = () => history("new");
    // A compaction's end reads the history without the state.
    await env.emit(
      { type: "connected", sessionId: "s1", isStreaming: true },
      { type: "compaction_end", reason: "threshold", result: { summary: "s", tokensBefore: 10, tokensAfter: 1, firstKeptEntryId: "x" } },
    );
    assert.deepEqual(env.hook.result.entryIds, ["new"]);

    reply.resolve(late === "state" ? running : history("old"));
    await env.step();
    assert.deepEqual(env.hook.result.entryIds, ["new"]);
    assert.equal(env.hook.result.agentRunning, true);
    assert.equal(env.hook.result.systemPrompt, "prompt");
    assert.deepEqual(env.hook.result.queuedMessages.steering, ["later"]);
  });
}

test("a late mount response that rebuilt the session still moves the stream to it", async (t) => {
  const mount = deferred();
  const env = await renderSession(t, { server: { read: () => mount.promise } });
  env.server.read = () => history("new");
  await reconnect(env);
  const [stream] = env.open();
  mount.resolve({ ...history("old"), wrapperRebuilt: true });
  await env.step();
  assert.equal(stream.readyState, 2);
  assert.equal(env.open().length, 1);
  assert.deepEqual(env.hook.result.entryIds, ["new"]);
});
