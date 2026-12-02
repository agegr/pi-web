import assert from "node:assert/strict";
import test from "node:test";
import { newTerminalTab, nextTerminalNumber, restoreTerminalTabs, terminalTabLabel } from "./terminal-tab-state.ts";

test("restored workspace tabs retain terminal identity and never request a new shell", () => {
  const first = newTerminalTab("/repo/worktree-a");
  const second = newTerminalTab("/repo/worktree-b");
  assert.notEqual(first.id, second.id);
  const saved = restoreTerminalTabs(JSON.stringify({ tabs: [first, second], activeId: second.id, open: true }));
  assert.deepEqual(saved, {
    tabs: [{ ...first, restored: true }, { ...second, restored: true }],
    activeId: second.id,
    open: true,
  });
});

test("storage corruption cannot create invalid or duplicate terminal tabs", () => {
  assert.deepEqual(restoreTerminalTabs("broken"), { tabs: [], activeId: null, open: false });
  assert.deepEqual(restoreTerminalTabs(null), { tabs: [], activeId: null, open: false });
  const tab = newTerminalTab("/repo");
  const saved = restoreTerminalTabs(JSON.stringify({
    tabs: [null, {}, tab, tab, { ...tab, id: "../../bad" }, { ...tab, cwd: null }],
    activeId: "missing",
  }));
  assert.deepEqual(saved, { tabs: [{ ...tab, restored: true }], activeId: null, open: false });
});

test("a folder's several terminals are each restored with their own shell and number", () => {
  const first = newTerminalTab("/repo");
  const second = newTerminalTab("/repo", 2);
  const other = newTerminalTab("/elsewhere");
  const saved = restoreTerminalTabs(JSON.stringify({ tabs: [first, other, second], activeId: second.id, open: true }));
  assert.deepEqual(saved.tabs, [{ ...first, restored: true }, { ...other, restored: true }, { ...second, restored: true }]);
  assert.equal(saved.activeId, second.id);
});

test("a tab saved without a number, or with a broken one, is its folder's first", () => {
  const tab = newTerminalTab("/repo");
  const other = newTerminalTab("/elsewhere");
  const saved = restoreTerminalTabs(JSON.stringify({ tabs: [{ id: tab.id, cwd: tab.cwd }, { ...other, n: "2" }] }));
  assert.deepEqual(saved.tabs.map((restored) => restored.n), [1, 1]);
});

test("a new terminal takes the lowest number its folder has free", () => {
  const tabs = [newTerminalTab("/repo"), newTerminalTab("/repo", 3), newTerminalTab("/other", 2)];
  assert.equal(nextTerminalNumber(tabs, "/repo"), 2);
  assert.equal(nextTerminalNumber(tabs, "/other"), 1);
  assert.equal(nextTerminalNumber([], "/repo"), 1);
});

test("a terminal's label shows its number from the second on", () => {
  assert.equal(terminalTabLabel(newTerminalTab("/repo"), "repo"), "repo");
  assert.equal(terminalTabLabel(newTerminalTab("/repo", 2), "repo"), "repo (2)");
});
