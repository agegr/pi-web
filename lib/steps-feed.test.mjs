import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { createStepsFeed, EMPTY_STEPS_SNAPSHOT } = await jiti.import("./steps-feed.ts");

const turn = (id, overrides = {}) => ({
  id,
  label: `prompt ${id}`,
  messageCount: 2,
  toolCallCount: 1,
  running: false,
  content: null,
  ...overrides,
});

test("a new feed holds no turns and notifies nobody until set", () => {
  const feed = createStepsFeed();
  assert.equal(feed.getSnapshot(), EMPTY_STEPS_SNAPSHOT);
  feed.set([]);
  assert.equal(feed.getSnapshot(), EMPTY_STEPS_SNAPSHOT, "an empty update keeps the empty snapshot");
});

test("setting turns notifies subscribers and they see the new snapshot", () => {
  const feed = createStepsFeed();
  const seen = [];
  const unsubscribe = feed.subscribe(() => seen.push(feed.getSnapshot()));
  const turns = [turn("a"), turn("b", { running: true })];
  feed.set(turns);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].turns, turns);
  assert.equal(feed.getSnapshot().turns[1].running, true);

  const updated = [turn("a", { messageCount: 3 }), turn("b", { running: true })];
  feed.set(updated);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].turns, updated);

  unsubscribe();
  feed.set([turn("a")]);
  assert.equal(seen.length, 2, "an unsubscribed listener hears nothing");
});

test("a chat that folds no turns clears the pane once, not on every render", () => {
  const feed = createStepsFeed();
  let notified = 0;
  feed.subscribe(() => { notified += 1; });
  feed.set([turn("a")]);
  feed.set([]);
  const empty = feed.getSnapshot();
  feed.set([]);
  assert.equal(notified, 2);
  assert.equal(feed.getSnapshot(), empty);
  assert.equal(empty.turns.length, 0);
});
