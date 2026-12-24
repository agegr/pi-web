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
  revalidateSessionView,
  selectWhenSessionViewReady,
  sessionViewReadUrl,
  snapshotMayBeStale,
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
  assert.equal(sessionViewReadUrl("a b"), "/api/sessions/a%20b?deferThinking=1&deferMedia=1&deferUploads=1&tree=summary");
  assert.equal(sessionViewReadUrl("s", true), "/api/sessions/s?deferThinking=1&deferMedia=1&deferUploads=1&tree=summary&force=1");
  assert.equal(sessionViewReadUrl("s", false, 120), "/api/sessions/s?deferThinking=1&deferMedia=1&deferUploads=1&tree=summary&tail=120");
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
  // pi's entry labels come back with the cached window, so its marks show at once.
  assert.deepEqual(snapshotOfSessionRead("s1", read({ labels: { e2: "done" } })).labels, { e2: "done" });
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

// A window whose newest message was sent at `time`.
function readAt(time, revision = "rev-1", extra = []) {
  const base = read({ snapshotRevision: revision });
  return {
    ...base,
    context: {
      ...base.context,
      messages: [{ role: "user", content: "a", timestamp: time - 10 }, { role: "assistant", content: [], timestamp: time }, ...extra],
      entryIds: ["e1", "e2", ...extra.map((_, i) => `x${i}`)],
    },
  };
}

test("a cached window is stale only when the session's last activity is newer", () => {
  const snapshot = snapshotOfSessionRead("s1", readAt(1_000));
  assert.equal(snapshotMayBeStale(snapshot, undefined), false);
  assert.equal(snapshotMayBeStale(snapshot, Number.NaN), false);
  assert.equal(snapshotMayBeStale(snapshot, 1_000), false);
  assert.equal(snapshotMayBeStale(snapshot, 999), false);
  assert.equal(snapshotMayBeStale(snapshot, 1_001), true);
  // Tool results and custom messages do not count, as in the session list.
  const withTool = snapshotOfSessionRead("s1", readAt(1_000, "rev-1", [{ role: "toolResult", content: [], timestamp: 5_000 }]));
  assert.equal(snapshotMayBeStale(withTool, 2_000), true);
  // A window without message times cannot be checked: re-read it.
  assert.equal(snapshotMayBeStale(snapshotOfSessionRead("s1", read()), 1), true);
});

test("a cached session with newer activity is re-read and painted once with the new window", async () => {
  reset();
  const calls = stubFetch();
  setSessionViewSnapshot(snapshotOfSessionRead("s1", readAt(1_000, "rev-old")));
  let selected = 0;
  let shownRevision = null;
  selectWhenSessionViewReady("s1", () => { selected++; shownRevision = peekSessionViewSnapshot("s1")?.revision; }, 10_000, 2_000);
  assert.equal(selected, 0, "the old session stays while the cached window is re-read");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, sessionViewReadUrl("s1", true), "the re-read checks the file for appends");
  calls[0].answer(readAt(2_000, "rev-new"));
  await flush();
  assert.equal(selected, 1);
  assert.equal(shownRevision, "rev-new");
});

test("a cached session without newer activity still opens at once", () => {
  reset();
  const calls = stubFetch();
  setSessionViewSnapshot(snapshotOfSessionRead("s1", readAt(2_000)));
  let selected = 0;
  selectWhenSessionViewReady("s1", () => { selected++; }, 10_000, 2_000);
  assert.equal(selected, 1);
  assert.equal(calls.length, 0);
});

test("a slow or failed re-read opens the cached window after the wait", async () => {
  reset();
  const calls = stubFetch();
  setSessionViewSnapshot(snapshotOfSessionRead("s1", readAt(1_000, "rev-old")));
  let selected = 0;
  selectWhenSessionViewReady("s1", () => { selected++; }, 20, 2_000);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(selected, 1);
  assert.equal(peekSessionViewSnapshot("s1")?.revision, "rev-old");

  setSessionViewSnapshot(snapshotOfSessionRead("s2", readAt(1_000, "rev-old")));
  selectWhenSessionViewReady("s2", () => { selected++; }, 10_000, 2_000);
  calls[1].fail(new Error("offline"));
  await flush();
  assert.equal(selected, 2);
  assert.equal(peekSessionViewSnapshot("s2")?.revision, "rev-old");
});

test("a re-read keeps a same-revision window and one stored meanwhile", async () => {
  reset();
  const calls = stubFetch();
  // Same revision: the cached (possibly wider) window stays.
  setSessionViewSnapshot({ ...snapshotOfSessionRead("s1", readAt(1_000, "rev-1")), entryIds: ["e0", "e1", "e2"] });
  const same = revalidateSessionView("s1");
  assert.equal(revalidateSessionView("s1"), same, "one re-read per session at a time");
  calls[0].answer(readAt(1_000, "rev-1"));
  await same;
  assert.deepEqual(peekSessionViewSnapshot("s1")?.entryIds, ["e0", "e1", "e2"]);

  // The chat stored a newer snapshot while the re-read ran: it wins.
  const late = revalidateSessionView("s1");
  setSessionViewSnapshot({ ...snapshotOfSessionRead("s1", readAt(3_000, "rev-chat")) });
  calls[1].answer(readAt(2_000, "rev-read"));
  await late;
  assert.equal(peekSessionViewSnapshot("s1")?.revision, "rev-chat");
});
