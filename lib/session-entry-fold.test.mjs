import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { foldSessionEntries, memoBySessionState } = await jiti.import("./session-entry-fold.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

const user = (text) => ({ role: "user", content: text, timestamp: 1 });

function countingFold(manager, cursors = new WeakMap()) {
  const fold = { visited: 0 };
  fold.ids = () => foldSessionEntries(manager, cursors, () => [], (ids, entry) => {
    fold.visited++;
    ids.push(entry.id);
  });
  return fold;
}

test("a fold visits each appended entry once, however long the session", () => {
  const manager = SessionManager.inMemory("/tmp");
  for (let i = 0; i < 1000; i++) manager.appendMessage(user(`m${i}`));
  const fold = countingFold(manager);
  assert.deepEqual(fold.ids(), manager.getEntries().map((entry) => entry.id));
  assert.equal(fold.visited, 1000);

  fold.visited = 0;
  assert.deepEqual(fold.ids(), manager.getEntries().map((entry) => entry.id));
  assert.equal(fold.visited, 0, "an unchanged session reads nothing");

  manager.appendMessage(user("next"));
  manager.appendMessage(user("and next"));
  assert.deepEqual(fold.ids(), manager.getEntries().map((entry) => entry.id));
  assert.equal(fold.visited, 2, "only what was appended");
});

test("a fold starts over when the history changed other than by appending under the leaf", () => {
  const manager = SessionManager.inMemory("/tmp");
  for (let i = 0; i < 5; i++) manager.appendMessage(user(`m${i}`));
  const fold = countingFold(manager);
  fold.ids();

  // A branch: the new entry hangs under an older one, not under the last.
  manager.branch(manager.getEntries()[1].id);
  manager.appendMessage(user("branched"));
  fold.visited = 0;
  assert.deepEqual(fold.ids(), manager.getEntries().map((entry) => entry.id));
  assert.equal(fold.visited, 6);

  // A reload: the same entries as new objects (here with a changed field), which the fold must not take for its own.
  const reloaded = {
    entries: manager.getEntries(),
    getEntries() { return this.entries; },
    getEntryCount() { return this.entries.length; },
    getLeafEntry() { return this.entries.at(-1); },
    getEntry(id) { return this.entries.find((entry) => entry.id === id); },
  };
  const cursors = new WeakMap();
  const timestamps = () => foldSessionEntries(reloaded, cursors, () => [], (list, entry) => list.push(entry.timestamp));
  timestamps();
  reloaded.entries = reloaded.entries.map((entry) => ({ ...entry, timestamp: "rewritten" }));
  assert.ok(timestamps().every((timestamp) => timestamp === "rewritten"));
});

test("a memo is kept until the session gains an entry, moves its leaf or a key changes", () => {
  const manager = SessionManager.inMemory("/tmp");
  manager.appendMessage(user("a"));
  manager.appendMessage(user("b"));
  const memos = new WeakMap();
  let computed = 0;
  const read = (extra = []) => memoBySessionState(manager, memos, extra, () => ++computed);

  assert.equal(read(), 1);
  assert.equal(read(), 1);
  manager.appendMessage(user("c"));
  assert.equal(read(), 2);
  manager.branch(manager.getEntries()[0].id);
  assert.equal(read(), 3);
  assert.equal(read(["summary"]), 4);
  assert.equal(read(["summary"]), 4);
});
