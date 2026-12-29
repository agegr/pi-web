import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { computeSessionTotalActiveMs, computeLiveSessionTotalActiveMs } = await jiti.import("./session-timing.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

const base = Date.parse("2026-01-01T00:00:00.000Z");
const timestamp = (ms) => new Date(base + ms).toISOString();
let nextId = 0;

function entry(type, ms, extra = {}) {
  return {
    type,
    id: String(++nextId),
    parentId: null,
    timestamp: timestamp(ms),
    ...extra,
  };
}
function message(role, ms, extra = {}) {
  return entry("message", ms, { ...extra, message: { role, content: [] } });
}

test("empty or single-entry session yields zero", () => {
  assert.equal(computeSessionTotalActiveMs([]), 0);
  assert.equal(computeSessionTotalActiveMs([message("user", 1000)]), 0);
});

test("counts active gaps within a turn", () => {
  const entries = [
    message("user", 1000),
    message("assistant", 4000),
    message("toolResult", 7000),
    message("assistant", 9000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 8000);
});

test("drops human idle before the next user message", () => {
  const entries = [
    message("user", 0),
    message("assistant", 3000),
    message("user", 20000),
    message("assistant", 23000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 6000);
});

test("keeps compacted history and compaction time in append order", () => {
  const entries = [
    message("user", 0),
    message("assistant", 3000),
    message("user", 20000),
    message("assistant", 25000),
    entry("compaction", 27000),
    message("assistant", 30000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 13000);
});

test("counts work appended on every branch exactly once", () => {
  const root = message("user", 0);
  const shared = message("assistant", 2000, { parentId: root.id });
  const branchAUser = message("user", 10000, { parentId: shared.id });
  const branchAResult = message("assistant", 13000, { parentId: branchAUser.id });
  const branchBUser = message("user", 20000, { parentId: shared.id });
  const branchBResult = message("assistant", 24000, { parentId: branchBUser.id });
  const entries = [root, shared, branchAUser, branchAResult, branchBUser, branchBResult];
  assert.equal(computeSessionTotalActiveMs(entries), 9000);
});

test("treats user-initiated bash as a boundary", () => {
  const entries = [
    message("user", 0),
    message("assistant", 2000),
    message("bashExecution", 100000),
    message("user", 110000),
    message("assistant", 113000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 5000);
});

test("ignores metadata without breaking the active interval", () => {
  const entries = [
    message("user", 0),
    entry("model_change", 1000),
    message("assistant", 4000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 4000);
});

test("counts branch summaries and custom messages", () => {
  const entries = [
    message("user", 0),
    entry("branch_summary", 2000),
    entry("custom_message", 3000),
    message("assistant", 5000),
  ];
  assert.equal(computeSessionTotalActiveMs(entries), 5000);
});

test("skips invalid timestamps and ignores negative gaps", () => {
  const invalid = { ...message("assistant", 2000), timestamp: "invalid" };
  const entries = [message("user", 5000), invalid, message("assistant", 3000)];
  assert.equal(computeSessionTotalActiveMs(entries), 0);
});

test("a live session's active time folds only the entries appended since the last read", () => {
  const manager = SessionManager.inMemory("/tmp");
  let entriesCopied = 0;
  const getEntries = manager.getEntries.bind(manager);
  manager.getEntries = () => {
    entriesCopied++;
    return getEntries();
  };
  const at = (ms) => ({ timestamp: base + ms });
  manager.appendMessage({ role: "user", content: "go", ...at(0) });
  manager.appendMessage({ role: "assistant", content: [], ...at(3000) });
  // pi stamps entries with the time of the append; read them as appended.
  const expected = () => computeSessionTotalActiveMs(getEntries());

  assert.equal(computeLiveSessionTotalActiveMs(manager), expected());
  assert.equal(entriesCopied, 1);

  // A run's steps: each read carries on from the last, without copying the history again.
  for (let step = 0; step < 50; step++) {
    manager.appendMessage({ role: "assistant", content: [], ...at(4000 + step) });
    manager.appendMessage({ role: "toolResult", toolCallId: `c${step}`, toolName: "read", content: [], isError: false, ...at(4000 + step) });
    assert.equal(computeLiveSessionTotalActiveMs(manager), expected());
  }
  assert.equal(entriesCopied, 1);
  assert.equal(computeLiveSessionTotalActiveMs(manager), expected());
  assert.equal(entriesCopied, 1);

  // A branch moves the leaf off the end: the next append is not under the old last entry.
  manager.branch(manager.getEntries()[1].id);
  entriesCopied = 0;
  manager.appendMessage({ role: "user", content: "again", ...at(9000) });
  assert.equal(computeLiveSessionTotalActiveMs(manager), expected());
  assert.equal(entriesCopied, 1);
});
