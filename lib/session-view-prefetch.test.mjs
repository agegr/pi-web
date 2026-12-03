import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  getSessionViewSnapshot,
  peekSessionViewSnapshot,
  resetSessionViewCacheForTests,
  setSessionViewSnapshot,
} = await jiti.import("./session-view-cache.ts");
const {
  noteSessionNavigation,
  prefetchSessionView,
  resetSessionViewPrefetchForTests,
  selectWhenSessionViewReady,
  sessionViewReadUrl,
  snapshotOfSessionRead,
} = await jiti.import("./session-view-prefetch.ts");

function read(overrides = {}) {
  return {
    snapshotRevision: "rev-1",
    treeFormat: "summary",
    tree: [],
    leafId: "e2",
    context: {
      messages: [{ role: "user", content: "a" }, { role: "assistant", content: [] }],
      entryIds: ["e1", "e2"],
      oldestEntryId: "e1",
      hasMore: true,
      turnsBefore: 3,
      thinkingLevel: "high",
      model: { provider: "p", modelId: "m" },
    },
    stats: { tokens: 1 },
    totalActiveMs: 5,
    ...overrides,
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

// fetch stub: each call waits for the test to answer it.
function stubFetch() {
  const calls = [];
  globalThis.fetch = (url) => new Promise((resolve, reject) => {
    calls.push({
      url,
      answer: (body, status = 200) => resolve({ ok: status >= 200 && status < 300, status, json: async () => body }),
      fail: (error) => reject(error),
    });
  });
  return calls;
}

function reset() {
  resetSessionViewCacheForTests();
  resetSessionViewPrefetchForTests();
}

test("the read is the chat's own, and its snapshot keeps the window and cursor", () => {
  assert.equal(sessionViewReadUrl("a b"), "/api/sessions/a%20b?deferThinking=1&deferMedia=1&tree=summary");
  assert.equal(sessionViewReadUrl("s", true), "/api/sessions/s?deferThinking=1&deferMedia=1&tree=summary&force=1");
  const snapshot = snapshotOfSessionRead("s1", read());
  assert.deepEqual(snapshot, {
    sessionId: "s1",
    revision: "rev-1",
    messages: read().context.messages,
    entryIds: ["e1", "e2"],
    leafId: "e2",
    oldestEntryId: "e1",
    hasMore: true,
    turnsBefore: 3,
    summaryTree: [],
    thinkingLevel: "high",
    model: { provider: "p", modelId: "m" },
    stats: { tokens: 1 },
    totalActiveMs: 5,
    loadedEntryIds: ["e1", "e2"],
  });
  assert.equal(snapshotOfSessionRead("s1", read({ snapshotRevision: null })), null);
  assert.equal(snapshotOfSessionRead("s1", read({ treeFormat: undefined })), null);
});

test("a cached session is selected at once, inside the pick's own event", () => {
  reset();
  const calls = stubFetch();
  setSessionViewSnapshot(snapshotOfSessionRead("s1", read()));
  let selected = 0;
  selectWhenSessionViewReady("s1", () => { selected++; });
  assert.equal(selected, 1);
  assert.equal(calls.length, 0);
});

test("an uncached session is selected once its read is cached", async () => {
  reset();
  const calls = stubFetch();
  let selected = 0;
  selectWhenSessionViewReady("s1", () => { selected++; }, 10_000);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, sessionViewReadUrl("s1"));
  await flush();
  assert.equal(selected, 0, "the old session stays while the read runs");
  calls[0].answer(read());
  await flush();
  assert.equal(selected, 1);
  assert.equal(getSessionViewSnapshot("s1")?.revision, "rev-1");
});

test("a slow read selects after the wait, and a failed one selects too", async () => {
  reset();
  const calls = stubFetch();
  let selected = 0;
  selectWhenSessionViewReady("s1", () => { selected++; }, 20);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(selected, 1);
  calls[0].answer(read());
  await flush();
  assert.equal(selected, 1);

  selectWhenSessionViewReady("s2", () => { selected++; }, 10_000);
  calls[1].fail(new Error("offline"));
  await flush();
  assert.equal(selected, 2);
  assert.equal(peekSessionViewSnapshot("s2"), null);

  selectWhenSessionViewReady("s3", () => { selected++; }, 10_000);
  calls[2].answer({ error: "gone" }, 404);
  await flush();
  assert.equal(selected, 3);
});

test("a later pick or navigation drops a pick still waiting", async () => {
  reset();
  const calls = stubFetch();
  const picks = [];
  selectWhenSessionViewReady("s1", () => picks.push("s1"), 10_000);
  selectWhenSessionViewReady("s2", () => picks.push("s2"), 10_000);
  calls[0].answer(read());
  calls[1].answer(read());
  await flush();
  assert.deepEqual(picks, ["s2"]);

  selectWhenSessionViewReady("s3", () => picks.push("s3"), 10_000);
  noteSessionNavigation();
  calls[2].answer(read());
  await flush();
  assert.deepEqual(picks, ["s2"]);
});

test("one read per session at a time, and a snapshot stored meanwhile is kept", async () => {
  reset();
  const calls = stubFetch();
  const first = prefetchSessionView("s1");
  const second = prefetchSessionView("s1");
  assert.equal(calls.length, 1);
  // The chat left s1 meanwhile and cached its wider window.
  setSessionViewSnapshot({ ...snapshotOfSessionRead("s1", read()), revision: "rev-wide", entryIds: ["e0", "e1", "e2"] });
  calls[0].answer(read());
  await Promise.all([first, second]);
  assert.equal(peekSessionViewSnapshot("s1")?.revision, "rev-wide");
  await prefetchSessionView("s1");
  assert.equal(calls.length, 1, "a cached session is not read again");
});
