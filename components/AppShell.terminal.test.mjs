import assert from "node:assert/strict";
import test from "node:test";
import { newTerminalTab, planTerminalTakeIn, restoreTerminalTabs, takeInTerminals } from "./terminal-tab-state.ts";
import { fetchTerminalList, parseTerminalList } from "../lib/terminal-client.ts";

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

// --- Taking in the server's terminals that no page is connected to ---

const listed = (id, cwd, attached = 0) => ({ id, cwd, attached, exited: false });

test("a page with no saved tabs takes in the unattached terminals in order, one per folder", () => {
  const list = [listed("a".repeat(32), "/repo"), listed("b".repeat(32), "/other"), listed("c".repeat(32), "/repo")];
  const { tabs, added } = takeInTerminals([], list);
  assert.deepEqual(tabs, [
    { id: "a".repeat(32), cwd: "/repo", restored: true, takenIn: true },
    { id: "b".repeat(32), cwd: "/other", restored: true, takenIn: true },
  ]);
  assert.deepEqual(added, tabs);
});

test("taking in skips terminals another page is connected to, the page's own, and folders it has a terminal for", () => {
  const own = newTerminalTab("/repo");
  const list = [listed(own.id, "/repo"), listed("d".repeat(32), "/other", 1), listed("e".repeat(32), "/repo"), listed("f".repeat(32), "/third")];
  const { tabs, added } = takeInTerminals([own], list);
  assert.deepEqual(added, [{ id: "f".repeat(32), cwd: "/third", restored: true, takenIn: true }]);
  assert.deepEqual(tabs, [own, ...added]);
});

test("a desktop page that has just loaded opens its shut panel on the newest taken-in terminal", () => {
  const list = [listed("1".repeat(32), "/a"), listed("2".repeat(32), "/b")];
  const plan = planTerminalTakeIn({ tabs: [], list, when: "load", panelOpen: false, mobile: false });
  assert.deepEqual({ select: plan.select, panelOpen: plan.panelOpen, waiting: plan.waiting }, { select: "2".repeat(32), panelOpen: true, waiting: [] });
});

test("a phone, an open panel and later answers add the tabs and leave the panel and the selection alone, with the dot", () => {
  const list = [listed("1".repeat(32), "/a")];
  for (const page of [
    { when: "load", panelOpen: false, mobile: true },
    { when: "load", panelOpen: true, mobile: false },
    { when: "later", panelOpen: false, mobile: false },
  ]) {
    const plan = planTerminalTakeIn({ tabs: [], list, ...page });
    assert.equal(plan.tabs.length, 1, JSON.stringify(page));
    assert.equal(plan.select, undefined, JSON.stringify(page));
    assert.equal(plan.panelOpen, undefined, JSON.stringify(page));
    assert.deepEqual(plan.waiting, ["1".repeat(32)], JSON.stringify(page));
  }
  assert.equal(planTerminalTakeIn({ tabs: [], list: [listed("x", "/a", 1)], when: "load", panelOpen: false, mobile: false }), null, "nothing to take in changes nothing");
});

test("a list request that failed or answered something else takes nothing in", async (t) => {
  assert.equal(parseTerminalList(null), null);
  assert.equal(parseTerminalList({ error: "no" }), null);
  assert.equal(parseTerminalList({ terminals: [{ id: "x", cwd: "/r" }] }), null, "an entry without its streams count");
  assert.deepEqual(parseTerminalList({ terminals: [{ id: "x", cwd: "/r", attached: 0, exited: true }] }), [{ id: "x", cwd: "/r", attached: 0, exited: true }]);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("<html>", { status: 502 }));
  assert.equal(await fetchTerminalList(), null);
  fetch.mock.mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(await fetchTerminalList(), null);
  fetch.mock.mockImplementation(async () => Response.json({ terminals: [listed("y", "/r")] }));
  assert.deepEqual(await fetchTerminalList(), [listed("y", "/r")]);
});
