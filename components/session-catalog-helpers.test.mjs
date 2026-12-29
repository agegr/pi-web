import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { applyCatalogAnswer, mergeCatalogRow, checkUnlistedRunningSessions } = await jiti.import("./session-catalog-helpers.ts");

function row(overrides = {}) {
  return {
    path: "/s.jsonl", id: "s1", cwd: "/p", created: "2026-01-01", modified: "2026-01-02",
    messageCount: 0, firstMessage: "", transient: false, ...overrides,
  };
}

test("a hydrated row clears the pending marker the first paint set", () => {
  // The catalogue omits detailsPending once details arrive, so a plain spread
  // would leave the selected session marked pending forever.
  const pending = row({ detailsPending: true, messageCount: 0, firstMessage: "" });
  const hydrated = row({ messageCount: 12, firstMessage: "real first message" });
  const merged = mergeCatalogRow(pending, hydrated);
  assert.equal(merged.detailsPending, undefined);
  assert.equal(merged.messageCount, 12);
  assert.equal(merged.firstMessage, "real first message");
});

test("dropped optional keys are cleared, not inherited", () => {
  const current = row({
    relation: { kind: "fork" },
    branch: "feature/x",
    isWorktree: true,
  });
  const merged = mergeCatalogRow(current, row());
  assert.equal(merged.relation, undefined);
  assert.equal(merged.branch, undefined);
  assert.equal(merged.isWorktree, undefined);
});

test("a locally applied title survives until the catalogue carries it", () => {
  // AppShell writes an auto-generated name onto the selected session before the
  // next listing has picked it up off disk.
  const named = row({ name: "auto-generated title" });
  const merged = mergeCatalogRow(named, row());
  assert.equal(merged.name, "auto-generated title");
  // ...and the catalogue wins once it does carry one.
  assert.equal(mergeCatalogRow(named, row({ name: "renamed on disk" })).name, "renamed on disk");
});

test("values the catalogue does carry always win", () => {
  const merged = mergeCatalogRow(row({ modified: "2026-01-02", messageCount: 1 }), row({ modified: "2026-06-01", messageCount: 99, relation: { kind: "subagent", parentSessionId: "p1" } }));
  assert.equal(merged.modified, "2026-06-01");
  assert.equal(merged.messageCount, 99);
  assert.deepEqual(merged.relation, { kind: "subagent", parentSessionId: "p1" });
});

test("a persisted row clears the transient flag of a fresh session", () => {
  // After a fresh session's first run the sidebar's reload carries its file on
  // disk; that row is what turns on title generation for the selected session.
  const merged = mergeCatalogRow(row({ transient: true, path: "" }), row({ messageCount: 2 }));
  assert.equal(merged.transient, false);
  assert.equal(merged.path, "/s.jsonl");
});

test("checkUnlistedRunningSessions waits for initial summary load before checking running sessions", () => {
  // 1. Cold load: summary still in flight (loading=true, allSessions empty), poll sees A running.
  const duringColdLoad = checkUnlistedRunningSessions({
    loading: true,
    checkedAfterInitialLoad: false,
    runningSessionIds: new Set(["A"]),
    newlyRunningSessionIds: ["A"],
    listedSessionIds: new Set(),
  });
  assert.deepEqual(duringColdLoad, { shouldReload: false, nextCheckedAfterInitialLoad: false });

  // 2. Summary lands containing A -> no reload needed.
  const landedWithA = checkUnlistedRunningSessions({
    loading: false,
    checkedAfterInitialLoad: false,
    runningSessionIds: new Set(["A"]),
    newlyRunningSessionIds: [],
    listedSessionIds: new Set(["A", "B"]),
  });
  assert.deepEqual(landedWithA, { shouldReload: false, nextCheckedAfterInitialLoad: true });

  // 3. Summary lands missing A -> reload once, then stay quiet without looping.
  const landedMissingA = checkUnlistedRunningSessions({
    loading: false,
    checkedAfterInitialLoad: false,
    runningSessionIds: new Set(["A"]),
    newlyRunningSessionIds: [],
    listedSessionIds: new Set(["B"]),
  });
  assert.deepEqual(landedMissingA, { shouldReload: true, nextCheckedAfterInitialLoad: true });

  const afterReloadWait = checkUnlistedRunningSessions({
    loading: false,
    checkedAfterInitialLoad: true,
    runningSessionIds: new Set(["A"]),
    newlyRunningSessionIds: [],
    listedSessionIds: new Set(["B"]),
  });
  assert.deepEqual(afterReloadWait, { shouldReload: false, nextCheckedAfterInitialLoad: true });

  // 4. Steady state: new unlisted running session C triggers reload.
  const steadyNewUnlisted = checkUnlistedRunningSessions({
    loading: false,
    checkedAfterInitialLoad: true,
    runningSessionIds: new Set(["A", "C"]),
    newlyRunningSessionIds: ["C"],
    listedSessionIds: new Set(["A", "B"]),
  });
  assert.deepEqual(steadyNewUnlisted, { shouldReload: true, nextCheckedAfterInitialLoad: true });

  // 5. Steady state: already-listed session B starts running -> no reload needed.
  const steadyListed = checkUnlistedRunningSessions({
    loading: false,
    checkedAfterInitialLoad: true,
    runningSessionIds: new Set(["A", "B"]),
    newlyRunningSessionIds: ["B"],
    listedSessionIds: new Set(["A", "B"]),
  });
  assert.deepEqual(steadyListed, { shouldReload: false, nextCheckedAfterInitialLoad: true });
});

test("an unchanged row keeps the session on screen, so the open chat does not re-render", () => {
  const current = row({ relation: { kind: "fork", originSessionId: "o" }, projectRoot: "/p" });
  const refreshed = row({ relation: { kind: "fork", originSessionId: "o" }, projectRoot: "/p" });
  assert.equal(mergeCatalogRow(current, refreshed), current);
  assert.notEqual(mergeCatalogRow(current, row({ projectRoot: "/p", relation: { kind: "fork" } })), current);
});

test("a list answer keeps every unchanged row, and an unchanged list, as they were", () => {
  const rows = Array.from({ length: 1000 }, (_, i) => row({ id: `s${i}`, modified: `2026-01-02T00:00:${String(59 - (i % 60)).padStart(2, "0")}.000Z` }));
  const previous = applyCatalogAnswer([], rows);
  // The whole list again, as new objects (an old page, a restarted server).
  assert.equal(applyCatalogAnswer(previous, rows.map((session) => ({ ...session, relation: undefined }))), previous);
  // A `since` answer with nothing in it.
  assert.equal(applyCatalogAnswer(previous, [], { removedIds: [], afterIds: [] }), previous);
  // One row changed, one added, one removed: only those are new, in the list's order.
  const changed = { ...previous[3], messageCount: 9 };
  const added = row({ id: "new", modified: "2026-01-03T00:00:00.000Z" });
  const next = applyCatalogAnswer(previous, [added, changed], { removedIds: [previous[5].id], afterIds: [null, previous[2].id] });
  assert.deepEqual(
    next.map((session) => session.id),
    ["new", ...previous.filter((_, index) => index !== 5).map((session) => session.id)],
  );
  assert.equal(next[0], added);
  assert.equal(next[4], changed);
  assert.equal(next.filter((session) => previous.includes(session)).length, 998);
});
