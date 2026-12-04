import assert from "node:assert/strict";
import test from "node:test";
import { renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// The stats panel's active time (sessionStats.totalActiveMs) has two readings: the
// session read's snapshot (`totalActiveMs`) and the live state's, keyed to the
// session it was read for. The rendered hook gets both on mount: the session read,
// then its state read.

const stats = {
  userMessages: 1, assistantMessages: 0, toolCalls: 0, toolResults: 0, totalMessages: 1,
  tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 }, cost: 0,
};

async function activeTime(t, { snapshotActiveMs, liveActiveMs }) {
  const session = await renderSession(t, {
    session: { id: "a", cwd: "/project", path: "/a.jsonl", name: "s" },
    server: {
      read: (sid) => sessionRead(sid, { totalActiveMs: snapshotActiveMs, stats }),
      state: () => ({ running: true, state: { totalActiveMs: liveActiveMs } }),
    },
  });
  return { ...session, totalActiveMs: () => session.hook.result.sessionStats.totalActiveMs };
}

test("a live reading ahead of the snapshot is shown while a run appends entries", async (t) => {
  const { totalActiveMs } = await activeTime(t, { snapshotActiveMs: 383_100_000, liveActiveMs: 406_500_000 });
  assert.equal(totalActiveMs(), 406_500_000);
});

test("a newer snapshot wins over an older live reading, as after a compaction", async (t) => {
  // Manual compaction appends its entry and only reloads the session, so the
  // snapshot advances without another state read.
  const { totalActiveMs } = await activeTime(t, { snapshotActiveMs: 407_327_590, liveActiveMs: 406_500_000 });
  assert.equal(totalActiveMs(), 407_327_590);
});

test("a live reading from another session is ignored", async (t) => {
  const session = await activeTime(t, { snapshotActiveMs: 1000, liveActiveMs: 999_000 });
  assert.equal(session.totalActiveMs(), 999_000);
  // A tool change rebuilds the session under a new id ("b"); the live reading is still a's.
  session.server.commands.set_tools = () => ({ sessionId: "b" });
  session.server.commands.get_state = () => ({});
  await session.hook.result.handleToolPresetChange("default");
  await session.step();
  // b's own read (here, after a rename) is the snapshot the panel shows.
  await session.hook.result.handleBuiltinSlashCommand("/name renamed");
  await session.step();
  assert.equal(session.hook.result.sessionStats.sessionId, "b");
  assert.equal(session.totalActiveMs(), 1000);
});

test("without either reading the panel shows none", async (t) => {
  const none = await activeTime(t, {});
  assert.equal(none.totalActiveMs(), undefined);
  await none.teardown();
  const live = await activeTime(t, { liveActiveMs: 5000 });
  assert.equal(live.totalActiveMs(), 5000);
});
