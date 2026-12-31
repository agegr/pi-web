import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// Through jiti: the module imports values of other modules without extensions.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  archiveDeleteQuestion,
  archiveGroupMenuItems,
  archiveMenuItems,
  copyTargetMenuItems,
  groupMenuItems,
  hasOtherProject,
  projectDeleteQuestion,
  sessionMenuItems,
  uploadMenuItems,
} = await jiti.import("./sidebar-menus.ts");
const { translateMessage } = await jiti.import("./i18n/format.ts");
const { getLocalePlugin } = await jiti.import("./i18n/registry.ts");
const messages = { en: getLocalePlugin("en").messages };
const t = (key, params) => translateMessage("en", key, messages, params);

const idle = { running: false, awaiting: false, unread: false, selected: false, transient: false };

/** Each item as "id: label [icon]" with its flags; a separator as "-". */
function shown(items) {
  return items.map((item) => (item.type === "separator"
    ? "-"
    : `${item.id}: ${item.label} [${item.icon}]${item.shortcut ? ` ${item.shortcut}` : ""}${item.danger ? " danger" : ""}${item.disabled ? " disabled" : ""}${item.disabledReason ? ` (${item.disabledReason})` : ""}`));
}

function item(items, id) {
  const found = items.find((entry) => entry.type === "item" && entry.id === id);
  assert.ok(found, `${id} is offered`);
  return found;
}

/** Selects an item as the menu would, recording whether it asked to stay open. */
function select(items, id, shiftKey = false) {
  let keptOpen = false;
  item(items, id).onSelect({ shiftKey, keepOpen: () => { keptOpen = true; } });
  return keptOpen;
}

function project(key, overrides = {}) {
  return { key, root: key, name: key.split("/").pop(), customName: null, pinned: false, current: false, ...overrides };
}

/** Group menu actions that record what was called. */
function groupActions(calls) {
  const record = (name) => (...args) => calls.push([name, ...args]);
  return {
    setPinned: record("setPinned"),
    rename: record("rename"),
    resetName: record("resetName"),
    openInFiles: record("openInFiles"),
    openInNewTab: record("openInNewTab"),
    openInFileManager: record("openInFileManager"),
    move: record("move"),
    setAllExpanded: record("setAllExpanded"),
    archiveOlder: record("archiveOlder"),
    archiveAll: record("archiveAll"),
    viewArchived: record("viewArchived"),
    askDelete: record("askDelete"),
  };
}

test("a session row's menu labels sessionMenuEntries(): Delete asks first, a running family's Archive says why it waits", () => {
  const runs = [];
  const items = sessionMenuItems({ context: "group", status: { ...idle, running: true } }, t, (id, { shiftKey, keepOpen }) => {
    runs.push([id, shiftKey]);
    if (id === "copy-to-project") keepOpen();
  });
  assert.deepEqual(shown(items), [
    "pin: Pin [pin] P",
    "rename: Rename [pencil] R",
    "fork: Fork [fork] F",
    "copy-to-project: Copy to another project… [folder] O",
    "mark-unread: Mark as unread [dot] U",
    "archive: Archive [archive] A disabled (Running)",
    "insert-into-chat: Insert into chat [message] I",
    "copy-id: Copy session ID [copy] C",
    "open-new-tab: Open in new tab [open-new-tab] T",
    "-",
    "delete: Delete… [trash] D danger",
  ]);
  // The separator's id is its place, unique in the menu.
  assert.equal(items[9].id, "separator-9");
  // The action and Shift reach the sidebar; the menu closes after it.
  assert.equal(select(items, "delete", true), false);
  assert.equal(select(items, "pin"), false);
  assert.deepEqual(runs, [["delete", true], ["pin", false]]);

  assert.deepEqual(
    shown(sessionMenuItems({ context: "pinned", status: { ...idle, unread: true } }, t, () => {})).slice(0, 5),
    ["unpin: Unpin [pin-off] P", "rename: Rename [pencil] R", "fork: Fork [fork] F", "copy-to-project: Copy to another project… [folder] O", "mark-read: Mark as read [dot-outline] U"],
  );
  assert.equal(item(sessionMenuItems({ context: "archive", status: idle }, t, () => {}), "unarchive").icon, "restore");
  // A transient session has no menu.
  assert.deepEqual(sessionMenuItems({ context: "group", status: { ...idle, transient: true } }, t, () => {}), []);
});

test("Copy to another project keeps the menu open for the sidebar's projects, its own checked and disabled, a folder last", () => {
  const row = sessionMenuItems({ context: "group", status: idle }, t, (id, { keepOpen }) => { if (id === "copy-to-project") keepOpen(); });
  assert.equal(select(row, "copy-to-project"), true);

  const alpha = project("/work/alpha", { current: true });
  const beta = project("/work/beta", { name: "Shop", customName: "Shop" });
  assert.equal(hasOtherProject(alpha, [alpha]), false, "nothing to list: the folder picker opens at once");
  assert.equal(hasOtherProject(alpha, [alpha, beta]), true);
  const calls = [];
  const items = copyTargetMenuItems(alpha, [beta, alpha], { copyTo: ({ root }) => calls.push(root), pickFolder: () => calls.push("folder") }, t);
  assert.deepEqual(shown(items), [
    "project:/work/beta: Shop [folder]",
    "project:/work/alpha: alpha [folder] disabled",
    "-",
    "other-folder: Other folder… [folder-open]",
  ]);
  assert.deepEqual(items.slice(0, 2).map(({ checked, title }) => [checked, title]), [[false, "/work/beta"], [true, "/work/alpha"]]);
  assert.equal(select(items, "project:/work/beta"), false);
  assert.equal(select(items, "other-folder"), false);
  assert.deepEqual(calls, ["/work/beta", "folder"]);
});

test("a group's menu: the project, its place in the list, its sessions, Delete all last", () => {
  const alpha = project("/work/alpha", { current: true });
  const beta = project("/work/beta");
  const input = {
    project: alpha,
    projects: [alpha, beta],
    groupExpansion: {},
    olderCount: 3,
    allCount: 6,
    archivedCount: 2,
    deletableCount: 5,
    fileManagerLabel: "Open in Finder",
  };
  const calls = [];
  const items = groupMenuItems(input, groupActions(calls), t);
  assert.deepEqual(shown(items), [
    "pin-project: Pin project [pin]",
    "rename-project: Rename… [pencil]",
    "open-in-files: Open in Files [folder]",
    "open-new-tab: Open in new tab [open-new-tab] T",
    "open-in-file-manager: Open in Finder [folder-open]",
    "-",
    "move-up: Move up [chevron-up] disabled",
    "move-down: Move down [chevron-down]",
    // Only the current project is open: nothing else to collapse.
    "collapse-others: Collapse other projects [chevron] disabled",
    "expand-all: Expand all projects [chevron-down]",
    "-",
    "archive-older: Archive sessions older than 7 days · 3 [archive]",
    "archive-all: Archive all sessions · 6 [archive]",
    "view-archived: View archived · 2 [archive]",
    "delete-all: Delete all sessions… · 5 [trash] danger",
  ]);

  // Each item acts on the menu's project; Delete all keeps the menu open for its question.
  for (const id of ["pin-project", "rename-project", "open-in-files", "open-new-tab", "open-in-file-manager", "move-down", "archive-older", "archive-all", "view-archived"]) {
    assert.equal(select(items, id), false, id);
  }
  assert.equal(select(items, "delete-all"), true, "Delete all turns the menu into its question");
  assert.deepEqual(calls, [
    ["setPinned", true],
    ["rename"],
    ["openInFiles"],
    ["openInNewTab"],
    ["openInFileManager"],
    ["move", "/work/beta", "after"],
    ["archiveOlder"],
    ["archiveAll"],
    ["viewArchived"],
    ["askDelete"],
  ]);

  // Collapse others keeps this project open and folds the rest; Expand all opens every group.
  calls.length = 0;
  select(items, "collapse-others");
  select(items, "expand-all");
  const [[, collapseOthers], [, expandAll]] = calls;
  assert.deepEqual([alpha, beta].map(collapseOthers), [true, false]);
  assert.deepEqual([alpha, beta].map(expandAll), [true, true]);
});

test("a group's menu follows the project: pinned, named, its band's edges, the groups' folds, empty counts", () => {
  const pinned = project("/work/pinned", { pinned: true, customName: "Mine", name: "Mine" });
  const other = project("/work/other");
  const last = project("/work/last");
  const input = {
    project: pinned,
    projects: [pinned, other, last],
    groupExpansion: { "/work/other": true, "/work/last": true },
    olderCount: 0,
    allCount: 0,
    archivedCount: 0,
    deletableCount: 0,
    fileManagerLabel: null,
  };
  const calls = [];
  const items = groupMenuItems(input, groupActions(calls), t);
  assert.deepEqual(shown(items), [
    "pin-project: Unpin project [pin-off]",
    "rename-project: Rename… [pencil]",
    "reset-project-name: Reset name [restore]",
    "open-in-files: Open in Files [folder]",
    "open-new-tab: Open in new tab [open-new-tab] T",
    // No file manager this browser can open: no item.
    "-",
    // The only pinned project: alone in its band, it moves neither way.
    "move-up: Move up [chevron-up] disabled",
    "move-down: Move down [chevron-down] disabled",
    // Every group open (a pinned one by default): nothing to expand.
    "collapse-others: Collapse other projects [chevron]",
    "expand-all: Expand all projects [chevron-down] disabled",
    "-",
    "archive-older: Archive sessions older than 7 days · 0 [archive] disabled",
    "archive-all: Archive all sessions · 0 [archive] disabled",
    "view-archived: View archived · 0 [archive] disabled",
    "delete-all: Delete all sessions… · 0 [trash] danger disabled",
  ]);
  select(items, "pin-project");
  select(items, "reset-project-name");
  assert.deepEqual(calls, [["setPinned", false], ["resetName"]]);

  // In the other band, Move up goes before its neighbour there.
  calls.length = 0;
  const lastItems = groupMenuItems({ ...input, project: last }, groupActions(calls), t);
  assert.equal(item(lastItems, "move-up").disabled, false);
  assert.equal(item(lastItems, "move-down").disabled, true);
  select(lastItems, "move-up");
  assert.deepEqual(calls, [["move", "/work/other", "before"]]);
  // That project open and every other one closed: Collapse others has nothing to do.
  const onlyLast = { "/work/pinned": false, "/work/other": false, "/work/last": true };
  assert.equal(item(groupMenuItems({ ...input, project: last, groupExpansion: onlyLast }, groupActions([]), t), "collapse-others").disabled, true);
});

test("the archive's menus: a project header's two, the bar's fold, Restore all and the two deletes", () => {
  const calls = [];
  const header = archiveGroupMenuItems(4, {
    restoreAll: () => calls.push("restoreAll"),
    askDelete: () => calls.push("askDelete"),
  }, t);
  assert.deepEqual(shown(header), [
    "restore-all: Restore all · 4 [restore]",
    "-",
    "delete-all: Delete all… · 4 [trash] danger",
  ]);
  assert.equal(select(header, "restore-all"), false);
  assert.equal(select(header, "delete-all"), true);
  assert.deepEqual(calls.splice(0), ["restoreAll", "askDelete"]);
  assert.deepEqual(shown(archiveGroupMenuItems(0, { restoreAll() {}, askDelete() {} }, t)).filter((line) => line !== "-").map((line) => line.endsWith(" disabled")), [true, true]);

  const actions = {
    setAllExpanded: (expanded) => calls.push(["setAllExpanded", expanded]),
    restoreAll: () => calls.push(["restoreAll"]),
    askDelete: (scope) => calls.push(["askDelete", scope]),
  };
  const bar = archiveMenuItems({ groupCount: 3, foldedCount: 1, allCount: 6, oldCount: 2 }, actions, t);
  assert.deepEqual(shown(bar), [
    "collapse-all: Collapse all projects [chevron]",
    "expand-all: Expand all projects [chevron-down]",
    "-",
    "restore-all: Restore all · 6 [restore]",
    "delete-old: Delete archived over 30 days ago… · 2 [trash] danger",
    "delete-all: Delete all… · 6 [trash] danger",
  ]);
  for (const id of ["collapse-all", "expand-all", "restore-all"]) assert.equal(select(bar, id), false, id);
  assert.equal(select(bar, "delete-old"), true);
  assert.equal(select(bar, "delete-all"), true);
  assert.deepEqual(calls, [["setAllExpanded", false], ["setAllExpanded", true], ["restoreAll"], ["askDelete", "old"], ["askDelete", "all"]]);

  // Every project folded: nothing to collapse; none folded: nothing to expand; an empty archive: nothing to restore or delete.
  const disabled = (input) => archiveMenuItems(input, actions, t).filter((entry) => entry.type === "item" && entry.disabled).map((entry) => entry.id);
  assert.deepEqual(disabled({ groupCount: 2, foldedCount: 2, allCount: 1, oldCount: 0 }), ["collapse-all", "delete-old"]);
  assert.deepEqual(disabled({ groupCount: 0, foldedCount: 0, allCount: 0, oldCount: 0 }), ["collapse-all", "expand-all", "restore-all", "delete-old", "delete-all"]);
});

test("the Upload key's menu picks files or a folder", () => {
  const picks = [];
  const items = uploadMenuItems((kind) => picks.push(kind), t);
  assert.deepEqual(shown(items), ["upload-files: Upload files [file]", "upload-folder: Upload folder [folder]"]);
  select(items, "upload-files");
  select(items, "upload-folder");
  assert.deepEqual(picks, ["files", "folder"]);
});

test("a delete question names what goes and how many running families are kept", () => {
  const alpha = { name: "alpha", root: "/work/alpha", pinned: false };
  assert.deepEqual(projectDeleteQuestion(alpha, { ids: ["a", "b"], running: 0 }, 0, t), {
    heading: "Delete all sessions in alpha",
    headingTitle: "/work/alpha",
    notes: ["Pinned and archived sessions go too. This can’t be undone."],
    count: 2,
  });
  assert.deepEqual(projectDeleteQuestion(alpha, { ids: [], running: 3 }, 0, t).notes, [
    "Pinned and archived sessions go too. This can’t be undone.",
    "Sessions running now are kept (3).",
  ]);
  // Archive all sessions takes the project off the list: not a pinned one, nor with nothing to archive (above).
  const hint = "To only take the project off the list, archive its sessions instead.";
  assert.equal(projectDeleteQuestion(alpha, { ids: ["a", "b"], running: 0 }, 1, t).notes.at(-1), hint);
  assert.ok(!projectDeleteQuestion({ ...alpha, pinned: true }, { ids: ["a", "b"], running: 0 }, 1, t).notes.includes(hint));

  assert.deepEqual(archiveDeleteQuestion({ projectKey: "/work/alpha" }, alpha, 4, t), {
    heading: "Delete archived sessions in alpha",
    headingTitle: "/work/alpha",
    notes: ["Their subagent sessions go too. This can’t be undone."],
    count: 4,
  });
  const all = archiveDeleteQuestion("all", null, 7, t);
  assert.equal(all.heading, "Delete all archived sessions");
  assert.equal(all.headingTitle, undefined);
  assert.equal(all.count, 7);
  assert.equal(archiveDeleteQuestion("old", null, 1, t).heading, "Delete sessions archived over 30 days ago");
});
