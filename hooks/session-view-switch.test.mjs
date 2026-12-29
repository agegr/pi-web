import assert from "node:assert/strict";
import test from "node:test";
import { deferred, jiti, json, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// Switching sessions through the view cache (lib/session-view-prefetch.ts):
// a chat that opened before its pick's prefetch landed shows that read instead
// of downloading the window again, and a running session's window that grew far
// past a read is not cached when the chat leaves it.

const { getSessionViewSnapshot } = await jiti.import("@/lib/session-view-cache");
const { prefetchSessionView } = await jiti.import("@/lib/session-view-prefetch");

const entry = (n) => [`e${n}`, n % 2
  ? { role: "user", content: `prompt ${n}`, timestamp: n }
  : { role: "assistant", content: [{ type: "text", text: `answer ${n}` }], timestamp: n }];

function windowRead(sid, count) {
  const window = Array.from({ length: count }, (_, i) => entry(i + 1));
  return sessionRead(sid, {
    leafId: window.at(-1)[0],
    snapshotRevision: `r${count}`,
    context: { messages: window.map(([, message]) => message), entryIds: window.map(([id]) => id), oldestEntryId: "e1" },
  });
}

/** Starts the prefetch of s1 on a fetch of its own, answered when the test says. */
function prefetchUnderWay() {
  const reply = deferred();
  const saved = globalThis.fetch;
  globalThis.fetch = () => reply.promise;
  void prefetchSessionView("s1");
  globalThis.fetch = saved;
  return reply;
}

const sessionReads = (requests) => requests.filter(({ url }) => url.startsWith("/api/sessions/s1?"));

test("a chat that opens while its prefetch is under way shows that read, then sends the forced read", async (t) => {
  const prefetch = prefetchUnderWay();
  const { hook, requests, step } = await renderSession(t, { server: { read: (sid) => windowRead(sid, 4) } });
  assert.equal(sessionReads(requests).length, 0, "no second read of the window while the first is under way");
  assert.equal(hook.result.loading, true);

  prefetch.resolve(json(windowRead("s1", 4)));
  await step();
  assert.equal(hook.result.loading, false);
  assert.deepEqual(hook.result.entryIds, ["e1", "e2", "e3", "e4"]);
  const reads = sessionReads(requests);
  assert.equal(reads.length, 1);
  assert.match(reads[0].url, /force=1/);
});

test("a prefetch that fails leaves the chat to its forced read", async (t) => {
  const prefetch = prefetchUnderWay();
  const { hook, requests, step } = await renderSession(t, { server: { read: (sid) => windowRead(sid, 4) } });
  prefetch.resolve(json({ error: "down" }, 500));
  await step();
  assert.equal(sessionReads(requests).length, 1);
  assert.deepEqual(hook.result.entryIds, ["e1", "e2", "e3", "e4"]);
});

const running = { running: true, state: { isStreaming: true } };

async function leave(t, { count, state, reading = false }) {
  const session = await renderSession(t, {
    props: { isReadingHistory: () => reading },
    server: { read: (sid) => windowRead(sid, count), state: () => state, status: () => state },
  });
  assert.equal(session.hook.result.messages.length, count);
  session.unmount();
  return getSessionViewSnapshot("s1");
}

test("leaving a running session whose window is far wider than a read caches nothing", async (t) => {
  assert.equal(await leave(t, { count: 200, state: running }), null);
});

test("a reader further up a long run keeps the pages they were in", async (t) => {
  assert.equal((await leave(t, { count: 200, state: running, reading: true }))?.entryIds.length, 200);
});

test("a prefetch that never answers leaves the chat to its own read", async (t) => {
  const prefetch = prefetchUnderWay();
  t.after(() => prefetch.resolve(json({ error: "gone" }, 500)));
  const { hook, requests, tick } = await renderSession(t, { server: { read: (sid) => windowRead(sid, 4) } });
  await tick(5_000);
  assert.equal(sessionReads(requests).length, 1);
  assert.deepEqual(hook.result.entryIds, ["e1", "e2", "e3", "e4"]);
});

test("a running session's window a few reads wide stays cached", async (t) => {
  assert.equal((await leave(t, { count: 100, state: running }))?.entryIds.length, 100);
});

test("an idle session's wide window stays cached", async (t) => {
  assert.equal((await leave(t, { count: 200, state: { running: false } }))?.entryIds.length, 200);
});
