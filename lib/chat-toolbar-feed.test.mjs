import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createChatToolbarFeed, EMPTY_CHAT_TOOLBAR_STATE } = await jiti.import("./chat-toolbar-feed.ts");

function watched() {
  const feed = createChatToolbarFeed();
  let notified = 0;
  feed.subscribe(() => { notified += 1; });
  return { feed, notified: () => notified };
}

test("a feed starts empty and tells its toolbar only of real changes", () => {
  const { feed, notified } = watched();
  assert.equal(feed.getState(), EMPTY_CHAT_TOOLBAR_STATE);
  const tree = [{ entry: { id: "a" }, children: [] }];
  feed.set({ branchTree: tree, branchActiveLeafId: "a", branchSwitchLocked: false });
  assert.equal(notified(), 1);
  assert.equal(feed.getState().branchTree, tree);
  feed.set({ branchTree: tree, branchActiveLeafId: "a" });
  assert.equal(notified(), 1, "the same values notify nothing");
});

test("a plan review's announcement and its open-tab action reach the toolbar", () => {
  const { feed, notified } = watched();
  const review = { id: "pn-1", url: "http://localhost:4000", openedAt: 10 };
  feed.set({ planReview: review });
  assert.equal(notified(), 1);
  assert.deepEqual(feed.getState().planReview, review);
  feed.set({ planReview: review });
  assert.equal(notified(), 1, "the same review notifies nothing");
  feed.set({ planReview: null });
  assert.equal(feed.getState().planReview, null);
  let opened = 0;
  feed.setActions({ openPlanReviewTab: () => { opened += 1; } });
  feed.openPlanReviewTab();
  assert.equal(opened, 1);
});

test("the chat's actions register without a render, and the toolbar calls them", () => {
  const { feed, notified } = watched();
  const leaves = [];
  const reader = () => ({ sessionId: "s" });
  feed.setActions({ changeLeaf: (leafId) => leaves.push(leafId), readDebugSnapshot: reader });
  assert.equal(notified(), 0, "registering renders nothing");
  feed.changeLeaf("b");
  assert.deepEqual(leaves, ["b"]);
  assert.equal(feed.debugSnapshotReader, reader);
});

test("loading the system info shows while it runs, once at a time; the prompt ends it", async () => {
  const { feed } = watched();
  feed.loadSystemInfo();
  assert.equal(feed.getState().systemInfoLoading, false, "no loader yet");

  let finish;
  let loads = 0;
  feed.setActions({ loadSystemInfo: () => { loads += 1; return new Promise((resolve) => { finish = resolve; }); } });
  feed.loadSystemInfo();
  feed.loadSystemInfo();
  assert.equal(loads, 1);
  assert.equal(feed.getState().systemInfoLoading, true);
  feed.set({ systemPrompt: "You are pi." });
  assert.equal(feed.getState().systemInfoLoading, false);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(feed.getState().systemPrompt, "You are pi.");

  // A new loader (the session started) drops the load under way.
  feed.loadSystemInfo();
  assert.equal(feed.getState().systemInfoLoading, true);
  const stale = finish;
  feed.setActions({ loadSystemInfo: async () => {} });
  assert.equal(feed.getState().systemInfoLoading, false);
  feed.loadSystemInfo();
  stale();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(feed.getState().systemInfoLoading, false);
});

test("an auto-named session's title shows until the chat's stats change", () => {
  const { feed } = watched();
  const stats = { sessionId: "s", sessionName: undefined, userMessages: 1 };
  feed.set({ sessionStats: stats });
  feed.renameSession("other", "Nope");
  assert.equal(feed.getState().sessionStats, stats);
  feed.renameSession("s", "Named");
  assert.equal(feed.getState().sessionStats.sessionName, "Named");
  feed.set({ sessionStats: { ...stats, userMessages: 2 } });
  assert.equal(feed.getState().sessionStats.sessionName, undefined);
});

test("the toolbar learns whether the chat has turns", () => {
  const { feed, notified } = watched();
  assert.equal(feed.getState().hasTurns, false);
  feed.set({ hasTurns: true });
  assert.equal(notified(), 1);
  assert.equal(feed.getState().hasTurns, true);
  feed.set({ hasTurns: true });
  assert.equal(notified(), 1);
});
