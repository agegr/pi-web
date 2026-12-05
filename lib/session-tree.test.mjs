import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  GROUP_VISIBLE_LIMIT,
  PINNED_MORE_KEY,
  PINNED_VISIBLE_LIMIT,
  SHOW_MORE_STEP,
  SIDEBAR_ROW_HEIGHTS,
  adjacentProjectMove,
  autoScrollDelta,
  archivedFamilyIds,
  buildArchiveRows,
  buildSessionTree,
  effectiveGroupExpansion,
  familiesToArchive,
  familiesToDelete,
  familyIds,
  forgetKeptOpenGroups,
  forgetShownMoreOfFolded,
  getRowOffsets,
  getVisibleRowIndices,
  ghostTopFor,
  groupBlocks,
  groupDropAt,
  isFamilyArchived,
  isFamilyPinned,
  isGroupExpanded,
  keepOutgoingGroupOpen,
  locateSessionRow,
  nextProjectKeysToRecord,
  recentSectionOf,
  startOfLocalDay,
  REVEAL_EXPIRY_MS,
  REVEAL_MAX_MISSES,
  revealScrollTop,
  revealStep,
  showLessFamilies,
  showMoreFamilies,
  shownMoreFor,
  projectNameOf,
} = await jiti.import("./session-tree.ts");
const { listSessionFamilies } = await jiti.import("./session-family.ts");
const {
  MAX_PROJECT_ORDER_KEYS,
  MAX_SESSION_UI_IDS_PER_REQUEST,
  applySessionUiStateRequest,
} = await jiti.import("./session-ui-state-shared.ts");

const DAY = 86_400_000;
const BASE = Date.parse("2026-10-01T00:00:00.000Z");

function iso(ms) {
  return new Date(ms).toISOString();
}

function session(id, { project = "/work/alpha", cwd = project, modified = BASE, ...rest } = {}) {
  return {
    path: `${cwd}/${id}.jsonl`,
    id,
    cwd,
    projectRoot: project,
    projectKey: project,
    created: iso(modified),
    modified: iso(modified),
    messageCount: 1,
    firstMessage: id,
    ...rest,
  };
}

function subagent(id, parentSessionId, options = {}) {
  return session(id, {
    ...options,
    relation: { kind: "subagent", parentSessionId, profile: "explore", description: "Explore", status: "completed" },
  });
}

function uiState({ sessions = {}, projects = {}, projectOrder } = {}) {
  return { version: 1, revision: 0, sessions, projects, ...(projectOrder ? { projectOrder } : {}) };
}

function input(overrides = {}) {
  return {
    sessions: [],
    uiState: uiState(),
    runningIds: new Set(),
    unreadIds: new Set(),
    selectedSessionId: null,
    currentProject: null,
    groupExpansion: {},
    moreShown: {},
    pinnedCollapsed: false,
    ...overrides,
  };
}

function familyOf(sessions, rootId) {
  const family = listSessionFamilies(sessions).find((item) => item.root.id === rootId);
  assert.ok(family, `family ${rootId} not found`);
  return family;
}

function describeRows(rows) {
  return rows.map((row) => {
    switch (row.kind) {
      case "session": return `${row.context}:${row.family.root.id}`;
      case "group": return `group:${row.project.name}${row.expanded ? "" : " (collapsed)"}`;
      case "group-more": return `more:${row.hidden}${row.canShowLess ? " less" : ""}`;
      case "pinned-more": return `pinned-more:${row.hidden}${row.canShowLess ? " less" : ""}`;
      case "pinned-header": return `pinned:${row.count}`;
      case "recent-header": return `${row.section}:${row.count}${row.collapsed ? ` (collapsed ${row.running}/${row.awaiting}/${row.unread})` : ""}`;
      case "group-empty": return "empty";
      case "spacer": return "-";
      case "footer-archived": return `archived:${row.count}`;
      case "archive-group": return `archive-group:${row.project.name}:${row.count}${row.expanded ? "" : " (collapsed)"}`;
      default: return row.kind;
    }
  });
}

test("archived projects move together to the archive, including pinned, running and empty projects", () => {
  const sessions = [session("pinned"), session("running"), session("already"), session("other", { project: "/work/beta" })];
  const state = {
    ...uiState({ sessions: { pinned: { pinnedAt: 1 }, already: { archivedAt: BASE + 1 } }, projects: { "/work/alpha": { root: "/work/alpha", pinnedAt: 1 } } }),
    archivedProjects: {
      "/work/alpha": { root: "/work/alpha", archivedAt: BASE + 2 },
      "/work/empty": { root: "/work/empty", archivedAt: BASE + 3 },
    },
  };
  const args = input({ sessions, uiState: state, runningIds: new Set(["running"]), currentProject: { key: "/work/alpha", root: "/work/alpha" } });
  const tree = buildSessionTree(args);
  assert.deepEqual(tree.projects.map((project) => project.key), ["/work/beta"]);
  assert.equal(tree.archivedCount, 2);
  assert.equal(locateSessionRow(args, "running"), null);
  const archive = buildArchiveRows(args);
  assert.deepEqual(archive.filter((row) => row.kind === "archive-group").map((row) => [row.project.key, row.count, row.projectArchived]), [
    ["/work/empty", 0, true], ["/work/alpha", 3, true],
  ]);
  assert.deepEqual(new Set(archive.filter((row) => row.kind === "session").map((row) => row.family.root.id)), new Set(["pinned", "running", "already"]));
  assert.deepEqual(archivedFamilyIds(args, { projectKey: "/work/alpha" }), ["already"], "bulk deletion remains limited to individually archived sessions");
  const restored = applySessionUiStateRequest(state, { action: "archive-project", projectKey: "/work/alpha", root: "/work/alpha", archived: false }, BASE + 4).state;
  const after = buildSessionTree({ ...args, uiState: restored });
  assert.ok(after.projects.some((project) => project.key === "/work/alpha"));
  assert.ok(after.rows.some((row) => row.kind === "session" && row.family.root.id === "pinned"));
  assert.ok(buildArchiveRows({ ...args, uiState: restored }).some((row) => row.kind === "session" && row.family.root.id === "already"));
});

test("an awaiting member marks its family; the group header counts it as awaiting, not running", () => {
  const sessions = [session("root"), subagent("child", "root")];
  const currentProject = { key: "/work/alpha", root: "/work/alpha" };
  const viewing = (overrides) => buildSessionTree(input({ sessions, currentProject, ...overrides }));

  const awaiting = viewing({ runningIds: new Set(["child"]), awaitingIds: new Set(["child"]) });
  const row = awaiting.rows.find((item) => item.kind === "session");
  assert.equal(row.status.running, true, "an awaiting run is still running");
  assert.equal(row.status.awaiting, true);
  // The header counts what the row shows: the amber dot, not the spinner.
  const group = awaiting.rows.find((item) => item.kind === "group");
  assert.equal(group.running, 0);
  assert.equal(group.awaiting, 1);

  const running = viewing({ runningIds: new Set(["child"]) });
  assert.equal(running.rows.find((item) => item.kind === "session").status.awaiting, false);
  assert.equal(running.rows.find((item) => item.kind === "group").running, 1);
  assert.equal(running.rows.find((item) => item.kind === "group").awaiting, 0);
});

test("folded headers split running and awaiting families, pinned section included", () => {
  const sessions = [session("a"), session("b"), session("c"), session("p"), session("q")];
  const model = buildSessionTree(input({
    sessions,
    uiState: uiState({ sessions: { p: { pinnedAt: 1 }, q: { pinnedAt: 2 } } }),
    runningIds: new Set(["a", "b", "c", "p", "q"]),
    awaitingIds: new Set(["b", "c", "q"]),
    unreadIds: new Set(["a"]),
  }));
  const header = model.rows.find((item) => item.kind === "pinned-header");
  assert.equal(header.running, 1);
  assert.equal(header.awaiting, 1);
  const group = model.rows.find((item) => item.kind === "group");
  assert.equal(group.running, 1);
  assert.equal(group.awaiting, 2);
  assert.equal(group.unread, 1);
});

test("family ids list the root first, then every subagent", () => {
  const sessions = [session("root"), subagent("child", "root"), subagent("grandchild", "child")];
  assert.deepEqual(familyIds(familyOf(sessions, "root")), ["root", "child", "grandchild"]);
});

test("forks stay separate rows while subagents fold into their root", () => {
  const sessions = [
    session("parent", { modified: BASE }),
    session("fork", { modified: BASE + 2, relation: { kind: "fork", originSessionId: "parent" } }),
    subagent("child", "parent", { modified: BASE + 1 }),
  ];
  const model = buildSessionTree(input({ sessions, currentProject: { key: "/work/alpha", root: "/work/alpha" } }));
  assert.deepEqual(describeRows(model.rows), ["-", "group:alpha", "group:fork", "group:parent", "-", "footer-open"]);
  assert.deepEqual(model.rows[3].family.subagents.map((item) => item.id), ["child"]);
});

test("a family is archived until its root session gets a newer message", () => {
  const sessions = [session("root", { modified: BASE }), subagent("child", "root", { modified: BASE + 5 * DAY })];
  const family = familyOf(sessions, "root");
  const archivedLater = uiState({ sessions: { root: { archivedAt: BASE + DAY } } });
  const archivedBefore = uiState({ sessions: { root: { archivedAt: BASE - DAY } } });

  assert.equal(isFamilyArchived(family, archivedLater, new Set()), true, "subagent-only activity does not unarchive");
  assert.equal(isFamilyArchived(family, archivedBefore, new Set()), false, "a newer root message returns the family");
  assert.equal(isFamilyArchived(family, uiState({ sessions: { root: { archivedAt: BASE } } }), new Set()), true, "equal times stay archived");
  assert.equal(isFamilyArchived(family, uiState(), new Set()), false);
});

test("a running member keeps the family live; summary rows trust the flag", () => {
  const sessions = [session("root", { modified: BASE + 3 * DAY, detailsPending: true }), subagent("child", "root")];
  const family = familyOf(sessions, "root");
  const state = uiState({ sessions: { root: { archivedAt: BASE } } });

  assert.equal(isFamilyArchived(family, state, new Set()), true, "detailsPending ignores the stat time");
  assert.equal(isFamilyArchived(family, state, new Set(["child"])), false);
  assert.equal(isFamilyArchived(family, state, new Set(["root"])), false);
});

test("pinned requires a pin and a live family; prototype keys never match", () => {
  const sessions = [session("root"), session("constructor")];
  const family = familyOf(sessions, "root");
  assert.equal(isFamilyPinned(family, uiState({ sessions: { root: { pinnedAt: 1 } } }), new Set()), true);
  assert.equal(isFamilyPinned(family, uiState({ sessions: { root: { pinnedAt: 1, archivedAt: BASE + DAY } } }), new Set()), false);
  assert.equal(isFamilyPinned(family, uiState(), new Set()), false);
  const odd = familyOf(sessions, "constructor");
  assert.equal(isFamilyArchived(odd, uiState(), new Set()), false);
  assert.equal(isFamilyPinned(odd, uiState(), new Set()), false);
});

test("project names use the last path segment on POSIX and Windows", () => {
  assert.equal(projectNameOf("/Users/alex/pi-web"), "pi-web");
  assert.equal(projectNameOf("/Users/alex/pi-web/"), "pi-web");
  assert.equal(projectNameOf("C:\\Users\\Alex\\Project\\"), "Project");
  assert.equal(projectNameOf("C:\\Users\\Alex\\Project"), "Project");
  assert.equal(projectNameOf("C:/mixed\\sep/name"), "name");
  assert.equal(projectNameOf("/"), "/");
  assert.equal(projectNameOf("relative"), "relative");
  assert.equal(projectNameOf(""), "");
});

test("groups list the current project first among unpinned projects, then by activity", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 2 * DAY }),
    session("b1", { project: "/work/beta", modified: BASE + 3 * DAY }),
    subagent("a1-child", "a1", { project: "/work/alpha", modified: BASE + 4 * DAY }),
  ];
  const model = buildSessionTree(input({
    sessions,
    currentProject: { key: "/work/fresh", root: "/work/fresh" },
  }));

  assert.deepEqual(model.projects.map((project) => project.name), ["fresh", "alpha", "beta"]);
  // A spacer opens the list, parts the groups and closes them before the footer.
  assert.deepEqual(describeRows(model.rows), [
    "-", "group:fresh", "empty",
    "-", "group:alpha (collapsed)",
    "-", "group:beta (collapsed)", "-",
    "footer-open",
  ]);
  assert.equal(model.projects[0].current, true);
  assert.equal(model.archivedCount, 0);
});

test("pinned projects come first in pin order and use the stored root without sessions", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 9 * DAY }),
    session("b1", { project: "/work/beta", modified: BASE }),
  ];
  const state = uiState({
    projects: {
      "/work/gamma": { pinnedAt: 20, root: "/work/gamma" },
      "/work/beta": { pinnedAt: 10, root: "/stale/beta" },
    },
  });
  const model = buildSessionTree(input({ sessions, uiState: state }));

  assert.deepEqual(model.projects.map((project) => [project.name, project.root, project.pinned]), [
    ["beta", "/work/beta", true],
    ["gamma", "/work/gamma", true],
    ["alpha", "/work/alpha", false],
  ]);
  assert.deepEqual(describeRows(model.rows), [
    "-", "group:beta", "group:b1",
    "-", "group:gamma", "empty",
    "-", "group:alpha (collapsed)", "-",
    "footer-open",
  ]);
});

test("a project root comes from its newest family", () => {
  const sessions = [
    session("old", { project: "C:\\Repo", modified: BASE }),
    { ...session("new", { project: "c:/repo", modified: BASE + DAY }), projectKey: "C:\\Repo" },
  ];
  const model = buildSessionTree(input({ sessions }));
  assert.equal(model.projects.length, 1);
  assert.equal(model.projects[0].root, "c:/repo");
  assert.equal(model.projects[0].key, "C:\\Repo");
});

test("a project's display name replaces its folder name everywhere, and changes nothing else", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 2 * DAY }),
    session("a2", { project: "/work/alpha", modified: BASE + DAY }),
    session("b1", { project: "/work/beta", modified: BASE + 3 * DAY }),
    session("c1", { project: "/work/gamma", modified: BASE }),
  ];
  const plain = uiState({
    sessions: { a2: { pinnedAt: 1 }, c1: { archivedAt: BASE + DAY } },
    projects: { "/work/beta": { pinnedAt: 5, root: "/work/beta" } },
    projectOrder: ["/work/alpha"],
  });
  // Two projects may share a name: the path (the header's tooltip) tells them apart.
  const named = { ...plain, projectNames: { "/work/alpha": "Thermal Models", "/work/beta": "Thermal Models", "/work/gamma": "Old <b>sims</b>", "/work/gone": "Gone" } };
  const before = buildSessionTree(input({ sessions, uiState: plain, currentProject: { key: "/work/alpha", root: "/work/alpha" } }));
  const after = buildSessionTree(input({ sessions, uiState: named, currentProject: { key: "/work/alpha", root: "/work/alpha" } }));

  assert.deepEqual(after.projects.map((project) => [project.key, project.root, project.name, project.customName]), [
    ["/work/beta", "/work/beta", "Thermal Models", "Thermal Models"],
    ["/work/alpha", "/work/alpha", "Thermal Models", "Thermal Models"],
  ]);
  assert.deepEqual(before.projects.map((project) => [project.name, project.customName]), [["beta", null], ["alpha", null]]);
  // Group headers and a pinned row's project label; same rows, order, pins and expansion otherwise.
  assert.deepEqual(describeRows(after.rows), describeRows(before.rows).map((row) => row.replace(/^group:(alpha|beta)/, "group:Thermal Models")));
  const pinnedRow = after.rows.find((row) => row.kind === "session" && row.context === "pinned");
  assert.equal(pinnedRow.project.name, "Thermal Models");
  assert.equal(pinnedRow.project.root, "/work/alpha");
  assert.deepEqual(
    after.rows.filter((row) => row.kind === "group").map((row) => [row.project.key, row.expanded, row.project.pinned, row.project.current]),
    before.rows.filter((row) => row.kind === "group").map((row) => [row.project.key, row.expanded, row.project.pinned, row.project.current]),
  );
  assert.deepEqual(after.unorderedKeysByBand, before.unorderedKeysByBand);
  assert.deepEqual(after.projectKeysToRecord, before.projectKeysToRecord);
  // The archive view's group headers too; markup-like text is only text.
  const archive = buildArchiveRows({ sessions, uiState: named, runningIds: new Set(), unreadIds: new Set(), selectedSessionId: null, currentProject: null });
  assert.deepEqual(describeRows(archive), ["archive-group:Old <b>sims</b>:1", "archive:c1"]);
});

test("expanded groups show six families plus running, unread and selected ones", () => {
  const sessions = Array.from({ length: 10 }, (_, index) => session(`s${index}`, { modified: BASE - index * 1000 }));
  sessions.push(subagent("s8-child", "s8", { modified: BASE - 8 * 1000 - 1 }));
  const current = { key: "/work/alpha", root: "/work/alpha" };
  const model = buildSessionTree(input({
    sessions,
    currentProject: current,
    runningIds: new Set(["s8-child"]),
    unreadIds: new Set(["s7"]),
    selectedSessionId: "s9",
  }));

  assert.equal(GROUP_VISIBLE_LIMIT, 6);
  assert.deepEqual(describeRows(model.rows), [
    "-", "group:alpha", "group:s0", "group:s1", "group:s2", "group:s3", "group:s4", "group:s5",
    "group:s7", "group:s8", "group:s9", "more:1", "-", "footer-open",
  ]);
  const group = model.rows[1];
  assert.equal(group.running, 1);
  assert.equal(group.unread, 1);
  const s8 = model.rows.find((row) => row.key === "session:group:s8");
  assert.deepEqual(s8.status, { running: true, awaiting: false, unread: false, selected: false, transient: false });
  assert.equal(model.rows.find((row) => row.key === "session:group:s9").status.selected, true);
});

test("show more reveals 20 families a click and offers show less", () => {
  assert.equal(SHOW_MORE_STEP, 20);
  const key = "/work/alpha";
  const sessions = Array.from({ length: 50 }, (_, index) => session(`s${index}`, { modified: BASE - index }));
  const base = input({ sessions, currentProject: { key, root: key } });
  const sessionCount = (model) => model.rows.filter((row) => row.kind === "session").length;
  const moreRow = (model) => model.rows.find((row) => row.kind === "group-more");

  const collapsed = buildSessionTree(base);
  assert.equal(sessionCount(collapsed), 6);
  assert.deepEqual(moreRow(collapsed), { kind: "group-more", key: `more:${key}`, projectKey: key, hidden: 44, canShowLess: false, nextShown: 20 });

  const once = showMoreFamilies({}, key, moreRow(collapsed).nextShown);
  assert.deepEqual(once, { [key]: 20 });
  const first = buildSessionTree({ ...base, moreShown: once });
  assert.equal(sessionCount(first), 26, "one click adds 20, not the whole project");
  assert.deepEqual(moreRow(first), { kind: "group-more", key: `more:${key}`, projectKey: key, hidden: 24, canShowLess: true, nextShown: 40 });

  const twice = showMoreFamilies(once, key, moreRow(first).nextShown);
  const second = buildSessionTree({ ...base, moreShown: twice });
  assert.equal(sessionCount(second), 46);
  assert.equal(moreRow(second).hidden, 4);

  const thrice = showMoreFamilies(twice, key, moreRow(second).nextShown);
  const all = buildSessionTree({ ...base, moreShown: thrice });
  assert.equal(sessionCount(all), 50, "the last click shows what is left");
  assert.deepEqual(moreRow(all), { kind: "group-more", key: `more:${key}`, projectKey: key, hidden: 0, canShowLess: true, nextShown: 44 });

  const folded = showLessFamilies(thrice, key);
  assert.deepEqual(folded, {});
  assert.deepEqual(describeRows(buildSessionTree({ ...base, moreShown: folded }).rows), describeRows(collapsed.rows));

  // Revealed sessions stay in activity order and keep running/unread/selected extras.
  const withExtras = buildSessionTree({ ...base, moreShown: once, selectedSessionId: "s40", runningIds: new Set(["s45"]) });
  const ids = withExtras.rows.filter((row) => row.kind === "session").map((row) => row.family.root.id);
  assert.deepEqual(ids.slice(0, 26), sessions.slice(0, 26).map((item) => item.id));
  assert.deepEqual(ids.slice(26), ["s40", "s45"]);
  assert.equal(moreRow(withExtras).hidden, 22);

  // Nothing to reveal or fold: no row, even with a leftover count.
  const small = buildSessionTree({ ...base, sessions: sessions.slice(0, 3), moreShown: once });
  assert.equal(small.rows.some((row) => row.kind === "group-more"), false);
});

test("each click reveals 20 more even when running, unread or selected families sit in the next window", () => {
  const key = "/work/alpha";
  const sessions = Array.from({ length: 60 }, (_, index) => session(`s${index}`, { modified: BASE - index }));
  // Ten unread families just past the base limit already show; they must not use up a click.
  const unreadIds = new Set(sessions.slice(8, 18).map((item) => item.id));
  const base = input({ sessions, unreadIds, currentProject: { key, root: key } });
  const visibleCount = (model) => model.rows.filter((row) => row.kind === "session").length;
  const hiddenOf = (model) => model.rows.find((row) => row.kind === "group-more")?.hidden;

  let moreShown = {};
  let model = buildSessionTree({ ...base, moreShown });
  assert.equal(visibleCount(model), 16);
  assert.equal(hiddenOf(model), 44);
  for (const [added, hidden] of [[20, 24], [20, 4], [4, 0]]) {
    const before = visibleCount(model);
    moreShown = showMoreFamilies(moreShown, key, model.rows.find((row) => row.kind === "group-more").nextShown);
    model = buildSessionTree({ ...base, moreShown });
    assert.equal(visibleCount(model) - before, added);
    assert.equal(hiddenOf(model), hidden);
  }
});

test("a revealed family turning selected, unread or running never brings in an older one", () => {
  // The bug: after "show more", picking the last revealed row (now selected,
  // so it showed "anyway" and stopped using up the click) revealed the next,
  // older family below it.
  const key = "/work/alpha";
  const sessions = Array.from({ length: 50 }, (_, index) => session(`s${index}`, { modified: BASE - index }));
  const base = input({ sessions, currentProject: { key, root: key }, moreShown: { [key]: 20 } });
  const ids = (model) => model.rows.filter((row) => row.kind === "session").map((row) => row.family.root.id);
  const window = sessions.slice(0, 26).map((item) => item.id);
  assert.deepEqual(ids(buildSessionTree(base)), window);
  for (const change of [
    { selectedSessionId: "s25" },
    { unreadIds: new Set(["s25"]) },
    { runningIds: new Set(["s25"]) },
    { selectedSessionId: "s10", unreadIds: new Set(["s20"]), runningIds: new Set(["s24"]) },
  ]) {
    const model = buildSessionTree({ ...base, ...change });
    assert.deepEqual(ids(model), window, JSON.stringify(change, (_key, value) => (value instanceof Set ? [...value] : value)));
    assert.equal(model.rows.find((row) => row.kind === "group-more").hidden, 24);
  }
  // A family past the window still shows while flagged, after the window.
  assert.deepEqual(ids(buildSessionTree({ ...base, selectedSessionId: "s30" })), [...window, "s30"]);
});

test("folding a group drops its show-more window, so it reopens with its first rows", () => {
  const key = "/work/alpha";
  const sessions = Array.from({ length: 40 }, (_, index) => session(`s${index}`, { modified: BASE - index }));
  const shown = { [key]: 20, "/work/beta": 20, [PINNED_MORE_KEY]: 20 };
  // A toggle folding one group: only its window goes.
  const one = forgetShownMoreOfFolded(shown, { [key]: false }, [key]);
  assert.deepEqual(one, { "/work/beta": 20, [PINNED_MORE_KEY]: 20 });
  const reopened = buildSessionTree(input({ sessions, currentProject: { key, root: key }, moreShown: one, groupExpansion: { [key]: true } }));
  assert.equal(reopened.rows.filter((row) => row.kind === "session").length, GROUP_VISIBLE_LIMIT);
  // A choice for every group (Alt+click, collapse others): the folded ones lose theirs.
  assert.deepEqual(forgetShownMoreOfFolded(shown, { [key]: true, "/work/beta": false }, null), { [key]: 20, [PINNED_MORE_KEY]: 20 });
  // Opening keeps the window, and nothing to drop returns the same object.
  assert.equal(forgetShownMoreOfFolded(shown, { [key]: true }, [key]), shown);
  assert.equal(forgetShownMoreOfFolded(shown, { "/work/gamma": false }, ["/work/gamma"]), shown);
});

test("show less appears only when it would fold rows back", () => {
  const key = "/work/alpha";
  // Seven families, the seventh running: it shows anyway, so nothing was revealed.
  const sessions = Array.from({ length: 7 }, (_, index) => session(`s${index}`, { modified: BASE - index }));
  const model = buildSessionTree(input({
    sessions,
    runningIds: new Set(["s6"]),
    currentProject: { key, root: key },
    moreShown: { [key]: 20 },
  }));
  assert.equal(model.rows.filter((row) => row.kind === "session").length, 7);
  assert.equal(model.rows.some((row) => row.kind === "group-more"), false, "no show less that would hide nothing");
});

test("show more counts are per key, ignore malformed values and leave other keys alone", () => {
  assert.equal(shownMoreFor({}, "a"), 0);
  assert.equal(shownMoreFor({ a: 20 }, "a"), 20);
  for (const bad of [-5, 0, Number.NaN, Infinity, "20", null]) assert.equal(shownMoreFor({ a: bad }, "a"), 0, String(bad));
  assert.equal(shownMoreFor({ a: 20.7 }, "a"), 20);
  assert.equal(shownMoreFor({}, "constructor"), 0, "inherited keys are not counts");
  assert.deepEqual(showMoreFamilies({ a: 20, b: 40 }, "b", 60), { a: 20, b: 60 });
  assert.deepEqual(showMoreFamilies({ a: Number.NaN }, "a", 20), { a: 20 });
  assert.deepEqual(showMoreFamilies({ a: 40 }, "a", 20), { a: 40 }, "a stale row never shrinks the window");
  const untouched = { a: 20 };
  assert.equal(showLessFamilies(untouched, "b"), untouched, "show less on another key keeps the same object");
  assert.deepEqual(showLessFamilies({ a: 20, b: 40 }, "a"), { b: 40 });
});

test("explicit group choices win over the current/pinned default", () => {
  const project = { key: "k", root: "/k", name: "k", pinned: false, current: true };
  assert.equal(isGroupExpanded(project, {}), true);
  assert.equal(isGroupExpanded(project, { k: false }), false);
  assert.equal(isGroupExpanded({ ...project, current: false }, {}), false);
  assert.equal(isGroupExpanded({ ...project, current: false, pinned: true }, {}), true);
  assert.equal(isGroupExpanded({ ...project, current: false }, { k: true }), true);
  assert.equal(isGroupExpanded({ ...project, key: "constructor", current: false }, {}), false);

  const sessions = [session("a1")];
  const model = buildSessionTree(input({ sessions, groupExpansion: { "/work/alpha": true } }));
  assert.deepEqual(describeRows(model.rows), ["-", "group:alpha", "group:a1", "-", "footer-open"]);
});

test("a group open only because it was current stays open for the page when another project becomes current", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 2 }),
    session("b1", { project: "/work/beta", modified: BASE + 1 }),
  ];
  const alpha = { key: "/work/alpha", root: "/work/alpha" };
  const beta = { key: "/work/beta", root: "/work/beta" };
  const saved = { "/work/beta": true };
  // beta opened with its chevron, alpha open by the default; then a session of beta is picked.
  const before = buildSessionTree(input({ sessions, currentProject: alpha, groupExpansion: saved }));
  assert.deepEqual(describeRows(before.rows), ["-", "group:alpha", "group:a1", "-", "group:beta", "group:b1", "-", "footer-open"]);
  const after = buildSessionTree(input({ sessions, currentProject: beta, groupExpansion: saved }));
  const outgoing = after.projects.find((project) => project.key === alpha.key);
  const none = new Set();
  const kept = keepOutgoingGroupOpen(none, saved, outgoing);
  assert.deepEqual([...kept], ["/work/alpha"]);
  assert.deepEqual([...none], [], "a new set: the old one is never changed");
  assert.deepEqual(saved, { "/work/beta": true }, "the saved choices stay as they were");
  const settled = buildSessionTree(input({ sessions, currentProject: beta, groupExpansion: effectiveGroupExpansion(saved, kept) }));
  assert.deepEqual(describeRows(settled.rows), describeRows(before.rows), "no row moves");
  // After a reload only the saved choices are left: alpha is closed again.
  const reloaded = buildSessionTree(input({ sessions, currentProject: beta, groupExpansion: saved }));
  assert.deepEqual(describeRows(reloaded.rows), ["-", "group:alpha (collapsed)", "-", "group:beta", "group:b1", "-", "footer-open"]);

  // Nothing to keep: an explicit choice (open or closed), a group already
  // kept, a pinned project, the project still being current, or a project
  // whose group is gone.
  for (const choice of [false, true]) {
    assert.equal(keepOutgoingGroupOpen(none, { "/work/alpha": choice }, outgoing), none);
  }
  assert.equal(keepOutgoingGroupOpen(kept, {}, outgoing), kept);
  assert.equal(keepOutgoingGroupOpen(none, {}, { ...outgoing, pinned: true }), none);
  assert.equal(keepOutgoingGroupOpen(none, {}, { ...outgoing, current: true }), none);
  assert.equal(keepOutgoingGroupOpen(none, {}, undefined), none);
  // A raw cwd key replaced by the real project key (identity hydration) had only an empty group.
  const hydrated = buildSessionTree(input({ sessions, currentProject: alpha }));
  assert.equal(keepOutgoingGroupOpen(none, {}, hydrated.projects.find((project) => project.key === "/work/alpha/sub")), none);
});

test("the shown expansion lays the saved choices over the groups kept open for the page", () => {
  const saved = { "/work/a": false, "/work/b": true };
  // Nothing kept open: the saved choices themselves, so the tree's memo holds.
  assert.equal(effectiveGroupExpansion(saved, new Set()), saved);
  const shown = effectiveGroupExpansion(saved, new Set(["/work/c", "/work/a"]));
  assert.deepEqual(shown, { "/work/c": true, "/work/a": false, "/work/b": true }, "a saved choice wins");
  assert.deepEqual(saved, { "/work/a": false, "/work/b": true }, "never written into the saved choices");
  const project = { key: "/work/c", root: "/work/c", name: "c", customName: null, pinned: false, current: false };
  assert.equal(isGroupExpanded(project, saved), false);
  assert.equal(isGroupExpanded(project, shown), true);
  // Odd keys stay own properties.
  const odd = effectiveGroupExpansion({}, new Set(["__proto__", "constructor"]));
  assert.equal(Object.getPrototypeOf(odd), Object.prototype);
  assert.deepEqual(Object.keys(odd), ["__proto__", "constructor"]);
  assert.equal(Object.hasOwn(odd, "__proto__"), true);
});

test("an explicit choice replaces what the page kept open for its groups", () => {
  const kept = new Set(["/work/a", "/work/b"]);
  assert.deepEqual([...forgetKeptOpenGroups(kept, ["/work/a"])], ["/work/b"]);
  assert.deepEqual([...kept], ["/work/a", "/work/b"], "a new set: the old one is never changed");
  // A choice for groups that were not kept open, or none kept: the same set.
  assert.equal(forgetKeptOpenGroups(kept, ["/work/c"]), kept);
  assert.equal(forgetKeptOpenGroups(kept, []), kept);
  const none = new Set();
  assert.equal(forgetKeptOpenGroups(none, null), none);
  // A choice for every group at once (Alt+click, collapse others, expand all).
  assert.deepEqual([...forgetKeptOpenGroups(kept, null)], []);
});

test("pinned families move to the global section, newest pin first", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 3 }),
    session("a2", { project: "/work/alpha", modified: BASE + 2 }),
    session("b1", { project: "/work/beta", modified: BASE + 1 }),
  ];
  const state = uiState({ sessions: { a2: { pinnedAt: 100 }, b1: { pinnedAt: 200 } } });
  const model = buildSessionTree(input({
    sessions,
    uiState: state,
    unreadIds: new Set(["a2"]),
    groupExpansion: { "/work/alpha": true },
  }));

  assert.deepEqual(describeRows(model.rows), [
    "-", "pinned:2", "pinned:b1", "pinned:a2", "-",
    "group:alpha", "group:a1", "-",
    "footer-open",
  ]);
  assert.deepEqual(model.rows[1], { kind: "pinned-header", key: "pinned-header", count: 2, collapsed: false, running: 0, awaiting: 0, unread: 1 });
  const pinnedRow = model.rows[2];
  assert.equal(pinnedRow.project.name, "beta", "pinned rows carry their own project");
  assert.equal(model.projects.some((project) => project.key === "/work/beta"), false, "a project with only pinned families has no group");
  assert.equal(model.rows.find((row) => row.kind === "group").unread, 0, "group summaries exclude pinned families");

  const collapsed = buildSessionTree(input({ sessions, uiState: state, pinnedCollapsed: true, currentProject: { key: "/work/beta", root: "/work/beta" } }));
  assert.deepEqual(describeRows(collapsed.rows).slice(0, 3), ["-", "pinned:2", "-"]);
  assert.equal(collapsed.rows[1].collapsed, true);
  // beta's activity comes from its pinned family, so the newer alpha leads.
  assert.deepEqual(describeRows(collapsed.rows).slice(3), ["group:alpha (collapsed)", "-", "group:beta", "empty", "-", "footer-open"]);
});

test("the pinned section shows eight families, then more or less", () => {
  const sessions = Array.from({ length: 10 }, (_, index) => session(`p${index}`, { modified: BASE - index }));
  const pins = Object.fromEntries(sessions.map((item, index) => [item.id, { pinnedAt: 1000 - index }]));
  const base = input({ sessions, uiState: uiState({ sessions: pins }) });

  assert.equal(PINNED_VISIBLE_LIMIT, 8);
  const limited = buildSessionTree(base);
  assert.equal(limited.rows.filter((row) => row.kind === "session").length, 8);
  assert.deepEqual(limited.rows.find((row) => row.kind === "pinned-more"), { kind: "pinned-more", key: "pinned-more", hidden: 2, canShowLess: false, nextShown: 2 });

  const selected = buildSessionTree({ ...base, selectedSessionId: "p9" });
  assert.equal(selected.rows.some((row) => row.key === "session:pinned:p9"), true, "the selected pinned family stays visible");
  assert.equal(selected.rows.find((row) => row.kind === "pinned-more").hidden, 1);

  const all = buildSessionTree({ ...base, moreShown: showMoreFamilies({}, PINNED_MORE_KEY, limited.rows.find((row) => row.kind === "pinned-more").nextShown) });
  assert.equal(all.rows.filter((row) => row.kind === "session").length, 10);
  assert.deepEqual(all.rows.find((row) => row.kind === "pinned-more"), { kind: "pinned-more", key: "pinned-more", hidden: 0, canShowLess: true, nextShown: 2 });

  // The pinned section pages by 20 as well.
  const many = Array.from({ length: 40 }, (_, index) => session(`q${index}`, { modified: BASE - index }));
  const manyPins = Object.fromEntries(many.map((item, index) => [item.id, { pinnedAt: 1000 - index }]));
  const paged = buildSessionTree(input({ sessions: many, uiState: uiState({ sessions: manyPins }), moreShown: { [PINNED_MORE_KEY]: 20 } }));
  assert.equal(paged.rows.filter((row) => row.kind === "session").length, 28);
  assert.deepEqual(paged.rows.find((row) => row.kind === "pinned-more"), { kind: "pinned-more", key: "pinned-more", hidden: 12, canShowLess: true, nextShown: 32 });
});

test("archived families leave the tree and are counted across projects", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE }),
    session("a2", { project: "/work/alpha", modified: BASE - 1 }),
    session("b1", { project: "/work/beta", modified: BASE }),
  ];
  const state = uiState({ sessions: { a2: { archivedAt: BASE + DAY }, b1: { archivedAt: BASE + DAY } } });
  const model = buildSessionTree(input({ sessions, uiState: state, groupExpansion: { "/work/alpha": true } }));

  assert.deepEqual(describeRows(model.rows), ["-", "group:alpha", "group:a1", "-", "footer-open", "archived:2"]);
  assert.equal(model.archivedCount, 2);
});

test("with no sessions and no current or pinned project only the footer remains", () => {
  assert.deepEqual(describeRows(buildSessionTree(input()).rows), ["-", "footer-open"]);
  const allArchived = buildSessionTree(input({
    sessions: [session("a1")],
    uiState: uiState({ sessions: { a1: { archivedAt: BASE + DAY } } }),
  }));
  assert.deepEqual(describeRows(allArchived.rows), ["-", "footer-open", "archived:1"]);
  // Pinned families and no group: one spacer between the section and the footer.
  const pinnedOnly = buildSessionTree(input({
    sessions: [session("a1")],
    uiState: uiState({ sessions: { a1: { pinnedAt: 1 } } }),
  }));
  assert.deepEqual(describeRows(pinnedOnly.rows), ["-", "pinned:1", "pinned:a1", "-", "footer-open"]);
});

test("row keys are unique and session rows carry transient status", () => {
  const sessions = [
    session("a1", { project: "/work/alpha" }),
    session("a2", { project: "/work/alpha", transient: true }),
    session("b1", { project: "/work/beta" }),
    session("c1", { project: "/work/gamma" }),
  ];
  const model = buildSessionTree(input({
    sessions,
    uiState: uiState({ sessions: { b1: { pinnedAt: 1 } }, projects: { "/work/gamma": { pinnedAt: 1, root: "/work/gamma" } } }),
    currentProject: { key: "/work/alpha", root: "/work/alpha" },
  }));
  const keys = model.rows.map((row) => row.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.includes("session:pinned:b1"));
  assert.ok(keys.includes("session:group:a1"));
  assert.ok(keys.includes("group:/work/gamma"));
  // One spacer opens the list, one follows the pinned section, one parts each group from the one above, one comes before the footer.
  assert.deepEqual(model.rows.filter((row) => row.kind === "spacer").map((row) => row.key), ["top-spacer", "pinned-spacer", "group-spacer:/work/alpha", "footer-spacer"]);
  assert.equal(model.rows.find((row) => row.key === "session:group:a2").status.transient, true);
});

test("archive rows group by project, newest archive first", () => {
  const sessions = [
    session("a1", { project: "/work/alpha" }),
    session("a2", { project: "/work/alpha" }),
    session("b1", { project: "/work/beta" }),
    session("live", { project: "/work/beta" }),
  ];
  const state = uiState({
    sessions: {
      a1: { archivedAt: BASE + 1 * DAY },
      a2: { archivedAt: BASE + 3 * DAY },
      b1: { archivedAt: BASE + 2 * DAY },
    },
  });
  const rows = buildArchiveRows({
    sessions,
    uiState: state,
    runningIds: new Set(),
    unreadIds: new Set(["a1"]),
    selectedSessionId: "b1",
    currentProject: { key: "/work/beta", root: "/work/beta" },
  });

  assert.deepEqual(describeRows(rows), [
    "archive-group:alpha:2", "archive:a2", "archive:a1",
    "archive-group:beta:1", "archive:b1",
  ]);
  assert.equal(rows[2].status.unread, true);
  assert.equal(rows[4].status.selected, true);
  assert.equal(rows[3].project.current, true);
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);

  // A folded project keeps its header and count, without its rows.
  const folded = buildArchiveRows({
    sessions,
    uiState: state,
    runningIds: new Set(),
    unreadIds: new Set(),
    selectedSessionId: null,
    currentProject: null,
    collapsed: new Set(["/work/alpha"]),
  });
  assert.deepEqual(describeRows(folded), ["archive-group:alpha:2 (collapsed)", "archive-group:beta:1", "archive:b1"]);
});

test("the archive's bulk actions take every archived family, a project's, or those archived before a time", () => {
  const sessions = [
    session("a1", { project: "/work/alpha" }),
    session("a2", { project: "/work/alpha" }),
    subagent("a2-child", "a2", { project: "/work/alpha" }),
    session("b1", { project: "/work/beta" }),
    session("live", { project: "/work/beta" }),
    session("back", { project: "/work/beta", modified: BASE + 9 * DAY }),
  ];
  const state = uiState({
    sessions: {
      a1: { archivedAt: BASE + 1 * DAY },
      a2: { archivedAt: BASE + 3 * DAY },
      b1: { archivedAt: BASE + 2 * DAY },
      // A newer message brought it back: no longer archived.
      back: { archivedAt: BASE + 2 * DAY },
    },
  });
  const input = { sessions, uiState: state, runningIds: new Set() };
  assert.deepEqual(archivedFamilyIds(input).sort(), ["a1", "a2", "b1"]);
  assert.deepEqual(archivedFamilyIds(input, { projectKey: "/work/alpha" }).sort(), ["a1", "a2"]);
  assert.deepEqual(archivedFamilyIds(input, { archivedBefore: BASE + 3 * DAY }).sort(), ["a1", "b1"]);
  assert.deepEqual(archivedFamilyIds(input, { projectKey: "/work/beta", archivedBefore: BASE + 2 * DAY }), []);
  // A running member brings its family back, out of the archive's reach.
  assert.deepEqual(archivedFamilyIds({ ...input, runningIds: new Set(["a2-child"]) }).sort(), ["a1", "b1"]);
});

test("bulk archive candidates skip pinned, running, unread, selected, transient and recent families", () => {
  const now = BASE + 30 * DAY;
  const old = BASE;
  const sessions = [
    session("old", { modified: old }),
    session("pinned", { modified: old }),
    session("running", { modified: old }),
    subagent("running-child", "running", { modified: old }),
    session("unread", { modified: old }),
    session("selected", { modified: old }),
    session("transient", { modified: old, transient: true }),
    session("recent", { modified: now - DAY }),
    session("archived", { modified: old }),
    session("other", { project: "/work/beta", modified: old }),
    session("busy-family", { modified: old }),
    subagent("busy-child", "busy-family", { modified: now - DAY }),
  ];
  const ids = familiesToArchive({
    sessions,
    uiState: uiState({ sessions: { pinned: { pinnedAt: 1 }, archived: { archivedAt: now } } }),
    runningIds: new Set(["running-child"]),
    unreadIds: new Set(["unread"]),
    selectedSessionId: "selected",
  }, "/work/alpha", 7 * DAY, now);

  assert.deepEqual(ids, ["old"]);
});

test("familiesToArchive with \"all\" ignores the age, nothing else", () => {
  const now = BASE + 30 * DAY;
  const old = BASE;
  const sessions = [
    session("old", { modified: old }),
    session("pinned", { modified: old }),
    session("running", { modified: old }),
    subagent("running-child", "running", { modified: old }),
    session("unread", { modified: old }),
    session("selected", { modified: old }),
    session("transient", { modified: old, transient: true }),
    session("recent", { modified: now - DAY }),
    session("archived", { modified: old }),
    session("other", { project: "/work/beta", modified: old }),
  ];
  const ids = familiesToArchive({
    sessions,
    uiState: uiState({ sessions: { pinned: { pinnedAt: 1 }, archived: { archivedAt: now } } }),
    runningIds: new Set(["running-child"]),
    unreadIds: new Set(["unread"]),
    selectedSessionId: "selected",
  }, "/work/alpha", "all", now);

  // Every live family of the project, however new: the 7-day window is the only
  // thing "all" drops. The 7-day run above takes ["old"] from the same input.
  assert.deepEqual(ids.toSorted(), ["old", "recent"]);
});

test("a project's delete-all takes every saved family, pinned and archived ones too, and keeps running ones", () => {
  const sessions = [
    session("plain"),
    session("pinned"),
    session("archived"),
    session("in-worktree", { cwd: "/work/alpha-wt/feature" }),
    session("forked", { relation: { kind: "fork", originSessionId: "plain" } }),
    session("with-child"),
    subagent("child", "with-child"),
    session("running"),
    session("running-parent"),
    subagent("running-child", "running-parent"),
    session("awaiting"),
    session("transient", { transient: true }),
    session("other", { project: "/work/beta" }),
  ];
  const result = familiesToDelete({
    sessions,
    runningIds: new Set(["running", "running-child", "awaiting"]),
    awaitingIds: new Set(["awaiting"]),
  }, "/work/alpha");

  // Root ids only: the server deletes a family's subagent sessions with it.
  assert.deepEqual(result.ids.toSorted(), ["archived", "forked", "in-worktree", "pinned", "plain", "with-child"]);
  assert.equal(result.running, 3);
  assert.deepEqual(familiesToDelete({ sessions, runningIds: new Set() }, "/work/gamma"), { ids: [], running: 0 });
  // Waiting for input is a run too, even when only the awaiting set has it.
  assert.equal(familiesToDelete({ sessions: [session("asking")], runningIds: new Set(), awaitingIds: new Set(["asking"]) }, "/work/alpha").running, 1);
});

test("row offsets follow each kind's height for the layout", () => {
  const rows = [
    { kind: "group", key: "group:a" },
    { kind: "session", key: "session:group:a" },
    { kind: "spacer", key: "footer-spacer" },
    { kind: "footer-open", key: "footer-open" },
  ];
  assert.deepEqual(getRowOffsets(rows, "desktop"), [0, 28, 56, 64, 92]);
  assert.deepEqual(getRowOffsets(rows, "mobile"), [0, 44, 88, 96, 140]);
  assert.deepEqual(getRowOffsets([], "desktop"), [0]);
  assert.equal(SIDEBAR_ROW_HEIGHTS.mobile.session, 44);
  // Both section headers (the pinned section's and a project's) are a
  // session row's height.
  for (const layout of ["desktop", "mobile"]) {
    assert.equal(SIDEBAR_ROW_HEIGHTS[layout]["pinned-header"], SIDEBAR_ROW_HEIGHTS[layout].group, layout);
    assert.equal(SIDEBAR_ROW_HEIGHTS[layout].group, SIDEBAR_ROW_HEIGHTS[layout].session, layout);
  }
});

test("visible indices cover the viewport and overscan, sorted and unique", () => {
  const offsets = Array.from({ length: 2001 }, (_, index) => index * 32);
  const visible = getVisibleRowIndices(offsets, 3200, 320, 64);
  // Rows 98..111 intersect [3136, 3584).
  assert.deepEqual(visible, Array.from({ length: 14 }, (_, index) => 98 + index));

  const withFocus = getVisibleRowIndices(offsets, 3200, 320, 64, [5, 1500, 100, 5, -1, 2000, 1.5]);
  assert.deepEqual(withFocus, [5, ...visible, 1500]);

  assert.deepEqual(getVisibleRowIndices(offsets, 0, 64, 0), [0, 1]);
  assert.deepEqual(getVisibleRowIndices(offsets, 10, 32, 0), [0, 1]);
});

test("visible indices stay valid for short, empty and unmeasured lists", () => {
  const short = [0, 32, 64, 96, 128, 160];
  assert.deepEqual(getVisibleRowIndices(short, 5000, 320, 240), [], "scrolled past a list that shrank");
  assert.deepEqual(getVisibleRowIndices(short, 0, 320, 240), [0, 1, 2, 3, 4]);
  assert.deepEqual(getVisibleRowIndices([0], 0, 320, 240, [0]), []);
  const long = Array.from({ length: 101 }, (_, index) => index * 32);
  assert.equal(getVisibleRowIndices(long, 0, 0, 0).length, 19, "viewport 0 assumes 600px");
  assert.deepEqual(getVisibleRowIndices(long, Number.NaN, 0, 0), getVisibleRowIndices(long, 0, 600, 0));
});

test("a row out of view is scrolled to the middle; one in view stays put", () => {
  // Rows of 32px: row 10 spans 320-352.
  const offsets = Array.from({ length: 101 }, (_, index) => index * 32);
  assert.equal(revealScrollTop(offsets, 10, 0, 400), null, "wholly in view");
  assert.equal(revealScrollTop(offsets, 10, 300, 400), null);
  assert.equal(revealScrollTop(offsets, 10, 330, 400), 136, "partly above: centred");
  assert.equal(revealScrollTop(offsets, 10, 0, 340), 166, "partly below: centred");
  assert.equal(revealScrollTop(offsets, 1, 3000, 400), 0, "never above the top");
  assert.equal(revealScrollTop(offsets, 99, 0, 20), 3168, "a viewport smaller than the row puts its top first");
  // "start": a header goes to the top, in view or not, unless it is there.
  assert.equal(revealScrollTop(offsets, 10, 0, 400, "start"), 320);
  assert.equal(revealScrollTop(offsets, 10, 320, 400, "start"), null);
  assert.equal(revealScrollTop(offsets, 10, 900, 400, "start"), 320);
  for (const index of [-1, 100, 1.5, Number.NaN]) assert.equal(revealScrollTop(offsets, index, 0, 400), null);
});

test("'nearest' moves a row cut by an edge just far enough to show it whole; one out of view is centred", () => {
  // Rows of 32px: row 10 spans 320-352.
  const offsets = Array.from({ length: 101 }, (_, index) => index * 32);
  assert.equal(revealScrollTop(offsets, 10, 0, 400, "nearest"), null, "wholly in view");
  assert.equal(revealScrollTop(offsets, 10, 330, 400, "nearest"), 320, "cut by the top edge: its top on the edge");
  assert.equal(revealScrollTop(offsets, 10, 0, 340, "nearest"), 12, "cut by the bottom edge: its bottom on the edge");
  assert.equal(revealScrollTop(offsets, 10, 1000, 400, "nearest"), 136, "out of view: centred, as without a block");
  assert.equal(revealScrollTop(offsets, 10, 0, 300, "nearest"), 186, "just below the viewport: centred");
  // A row taller than the viewport shows its top.
  assert.equal(revealScrollTop(offsets, 99, 3170, 20, "nearest"), 3168);
  assert.equal(revealScrollTop(offsets, 99, 3150, 20, "nearest"), 3168);
});

test("the open session's row is its family's row in the pinned section or its group, with the fold over it", () => {
  const sessions = [
    session("a1"),
    subagent("a1-sub", "a1"),
    session("p1", { modified: BASE + DAY }),
    session("b1", { project: "/work/beta" }),
    session("old", { modified: BASE - DAY }),
  ];
  const state = uiState({ sessions: { p1: { pinnedAt: BASE }, old: { archivedAt: BASE } } });
  const at = (sessionId, overrides = {}) => locateSessionRow(input({ sessions, uiState: state, ...overrides }), sessionId);

  assert.deepEqual(at("a1"), { rowKey: "session:group:a1", projectKey: "/work/alpha", unfoldPinned: false, unfoldGroup: false, unfoldRecent: null });
  assert.deepEqual(at("a1-sub"), at("a1"), "a subagent opened in the chat is its root's row");
  assert.deepEqual(at("p1"), { rowKey: "session:pinned:p1", projectKey: "/work/alpha", unfoldPinned: false, unfoldGroup: false, unfoldRecent: null });
  assert.equal(at("p1", { pinnedCollapsed: true }).unfoldPinned, true);
  assert.equal(at("p1", { groupExpansion: { "/work/alpha": false } }).unfoldGroup, false, "a pinned row is not in its group");

  // Only a group folded on purpose is opened: one closed because its
  // project is not current opens when the session makes it current.
  assert.equal(at("b1", { groupExpansion: { "/work/beta": false } }).unfoldGroup, true);
  assert.equal(at("b1", { groupExpansion: { "/work/beta": true } }).unfoldGroup, false);
  assert.equal(at("b1").unfoldGroup, false);
  assert.equal(at("b1", { groupExpansion: { "/work/alpha": false } }).unfoldGroup, false, "another group's fold");

  // No row in the main tree: archived (not while it runs), or not in the list.
  assert.equal(at("old"), null);
  assert.equal(at("old", { runningIds: new Set(["old"]) }).rowKey, "session:group:old");
  assert.equal(at("fresh"), null);
  assert.equal(at("constructor"), null);
});

test("a reveal request is shown while fresh, waits a few rows updates for its row, and is dropped when old", () => {
  const at = 1_000_000;
  const request = { id: 7, at };
  assert.deepEqual(revealStep(null, request, true, at), { misses: { id: 7, misses: 0 }, action: "reveal" });

  // Missing rows: wait, then drop on the REVEAL_MAX_MISSES-th miss.
  let misses = null;
  for (let look = 1; look < REVEAL_MAX_MISSES; look++) {
    const step = revealStep(misses, request, false, at + look);
    assert.equal(step.action, "wait");
    assert.equal(step.misses.misses, look);
    misses = step.misses;
  }
  assert.equal(revealStep(misses, request, false, at + 10).action, "drop");
  // Found after a miss or two, while fresh: shown.
  assert.equal(revealStep(misses, request, true, at + 10).action, "reveal");

  // Too old, found or not: a row that turns up minutes later (its group
  // expanded), or a tree mounted again after the request went stale, never
  // scrolls to it.
  assert.equal(revealStep({ id: 7, misses: 1 }, request, true, at + REVEAL_EXPIRY_MS + 1).action, "drop");
  assert.equal(revealStep(null, request, true, at + 5 * 60_000).action, "drop");
  assert.equal(revealStep(null, request, false, at + REVEAL_EXPIRY_MS + 1).action, "drop");
  assert.equal(revealStep(null, request, true, at + REVEAL_EXPIRY_MS).action, "reveal", "the limit itself still counts");
  assert.equal(revealStep(null, { id: 7, at: Number.NaN }, true, at).action, "drop");

  // Another request starts its own count.
  assert.deepEqual(revealStep({ id: 7, misses: 2 }, { id: 8, at }, false, at), { misses: { id: 8, misses: 1 }, action: "wait" });
});

const names = (model) => model.projects.map((project) => project.name);
const keysOf = (projects) => projects.map((project) => project.key);
const pinnedProject = (pinnedAt, root) => ({ pinnedAt, root });

test("a project with a place keeps it when another project gets newer activity", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + DAY }),
    session("b1", { project: "/work/beta", modified: BASE + 2 * DAY }),
    session("c1", { project: "/work/gamma", modified: BASE + 3 * DAY }),
  ];
  assert.deepEqual(names(buildSessionTree(input({ sessions }))), ["gamma", "beta", "alpha"], "no order: by activity");
  const state = uiState({ projectOrder: ["/work/alpha", "/work/beta", "/work/gamma"] });
  assert.deepEqual(names(buildSessionTree(input({ sessions, uiState: state }))), ["alpha", "beta", "gamma"]);
  // A new message, a run, a selection or an unread marker in the last project moves nothing.
  const busy = buildSessionTree(input({
    sessions: [...sessions, session("c2", { project: "/work/gamma", modified: BASE + 9 * DAY })],
    uiState: state,
    runningIds: new Set(["c2"]),
    unreadIds: new Set(["c1"]),
    selectedSessionId: "c2",
    currentProject: { key: "/work/gamma", root: "/work/gamma" },
  }));
  assert.deepEqual(names(busy), ["alpha", "beta", "gamma"]);
  assert.deepEqual(busy.projectKeysToRecord, []);
  assert.deepEqual(busy.unorderedKeysByBand, { pinned: [], other: [] });
});

test("projects without a place come first in their band, those not saved on their own first of all", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 8 * DAY }),
    session("b1", { project: "/work/beta", modified: BASE + 9 * DAY }),
    session("d1", { project: "/work/delta", modified: BASE + DAY }),
    session("e1", { project: "/work/epsilon", modified: BASE + 5 * DAY }),
    session("t1", { project: "/work/temp", modified: BASE + 2 * DAY, transient: true }),
    session("x1", { project: "/work/hidden", modified: BASE }),
  ];
  const model = buildSessionTree(input({
    sessions,
    uiState: uiState({ sessions: { x1: { archivedAt: BASE + DAY } }, projectOrder: ["/gone", "/work/alpha", "/work/hidden", "/work/beta"] }),
    currentProject: { key: "/work/fresh", root: "/work/fresh" },
  }));
  // The empty current project and a project of transient sessions only, then
  // the new ones by activity, then the saved ones; saved keys not shown are skipped.
  assert.deepEqual(names(model), ["fresh", "temp", "epsilon", "delta", "alpha", "beta"]);
  assert.deepEqual(model.unorderedKeysByBand, { pinned: [], other: ["/work/fresh", "/work/temp", "/work/epsilon", "/work/delta"] });
  assert.deepEqual(model.projectKeysToRecord, ["/work/epsilon", "/work/delta"], "never the empty current project or a transient-only one");
});

test("the pinned band follows the stored order and stays above the others", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 9 * DAY }),
    session("p1s", { project: "/work/p1", modified: BASE }),
  ];
  const projects = {
    "/work/p1": pinnedProject(10, "/work/p1"),
    "/work/p2": pinnedProject(20, "/work/p2"),
    "/work/p3": pinnedProject(30, "/work/p3"),
    "/work/p4": pinnedProject(5, "/work/p4"),
  };
  const model = buildSessionTree(input({
    sessions,
    uiState: uiState({ projects, projectOrder: ["/work/p2", "/work/alpha", "/work/p1"] }),
  }));
  // Pinned without a place, in pin order (p4, p3), then the saved ones (p2, p1); then the others.
  assert.deepEqual(names(model), ["p4", "p3", "p2", "p1", "alpha"]);
  assert.deepEqual(model.unorderedKeysByBand, { pinned: ["/work/p4", "/work/p3"], other: [] });
  assert.deepEqual(model.projectKeysToRecord, ["/work/p4", "/work/p3"], "pinned projects are saved even without sessions");
});

test("a current project with a place keeps it while it has no sessions", () => {
  const model = buildSessionTree(input({
    sessions: [session("a1", { project: "/work/alpha" })],
    uiState: uiState({ projectOrder: ["/work/alpha", "/work/fresh"] }),
    currentProject: { key: "/work/fresh", root: "/work/fresh" },
  }));
  assert.deepEqual(names(model), ["alpha", "fresh"]);
});

/** Saving what the model asks to save never moves a group on screen. */
function assertSavingKeepsOrder(treeInput) {
  const before = buildSessionTree(treeInput);
  assert.ok(before.projectKeysToRecord.length > 0, "the case saves something");
  const saved = applySessionUiStateRequest(treeInput.uiState, { action: "add-projects", keys: before.projectKeysToRecord }, 0).state;
  const after = buildSessionTree({ ...treeInput, uiState: saved });
  assert.deepEqual(keysOf(after.projects), keysOf(before.projects));
  assert.deepEqual(after.projectKeysToRecord, []);
  return { before, after, saved };
}

test("saving new projects changes nothing on screen", () => {
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 3 * DAY }),
    session("b1", { project: "/work/beta", modified: BASE + DAY }),
    session("c1", { project: "/work/gamma", modified: BASE + 2 * DAY }),
  ];
  // No order yet: the first save records the activity order.
  const seed = assertSavingKeepsOrder(input({ sessions }));
  assert.deepEqual(seed.saved.projectOrder, ["/work/alpha", "/work/gamma", "/work/beta"]);
  // A transient-only project between two new ones, with a partial order.
  assertSavingKeepsOrder(input({
    sessions: [
      ...sessions,
      session("u1", { project: "/work/u1", modified: BASE + 9 * DAY }),
      session("t1", { project: "/work/temp", modified: BASE + 8 * DAY, transient: true }),
      session("u2", { project: "/work/u2", modified: BASE + 7 * DAY }),
    ],
    uiState: uiState({ projectOrder: ["/work/beta"] }),
  }));
  // Pinned projects without sessions, and the empty current project.
  const pinned = assertSavingKeepsOrder(input({
    sessions,
    uiState: uiState({
      projects: { "/work/p1": pinnedProject(20, "/work/p1"), "/work/p2": pinnedProject(10, "/work/p2") },
      projectOrder: ["/work/gamma"],
    }),
    currentProject: { key: "/work/fresh", root: "/work/fresh" },
  }));
  assert.deepEqual(names(pinned.after), ["p2", "p1", "fresh", "alpha", "beta", "gamma"]);
  assert.equal(pinned.saved.projectOrder.includes("/work/fresh"), false);
});

/** Projects "/work/d0000".."/work/d<count-1>", one session each, d0000 the newest. */
function manyProjects(count) {
  return Array.from({ length: count }, (_, index) => {
    const name = `d${String(index).padStart(4, "0")}`;
    return session(name, { project: `/work/${name}`, modified: BASE - index * 60_000 });
  });
}

test("saving more new projects than one request holds goes bottom first, so nothing moves on screen", () => {
  // As the sidebar does it: one request at a time, each key sent once,
  // until nothing is left or the list is full. Pinned projects without
  // sessions sit above the others, in the same list.
  for (const count of [600, 1200]) {
    const treeInput = input({
      sessions: manyProjects(count),
      uiState: uiState({ projects: { "/work/p1": pinnedProject(1, "/work/p1"), "/work/p2": pinnedProject(2, "/work/p2") } }),
    });
    const shown = keysOf(buildSessionTree(treeInput).projects);
    const sent = new Set();
    let state = treeInput.uiState;
    let requests = 0;
    for (;;) {
      if ((state.projectOrder?.length ?? 0) >= MAX_PROJECT_ORDER_KEYS) break;
      const model = buildSessionTree({ ...treeInput, uiState: state });
      const keys = nextProjectKeysToRecord(model.projectKeysToRecord, sent, MAX_SESSION_UI_IDS_PER_REQUEST);
      if (keys.length === 0) break;
      if (requests === 0) assert.deepEqual(keys, model.projectKeysToRecord.slice(-MAX_SESSION_UI_IDS_PER_REQUEST), "the bottom ones first");
      for (const key of keys) sent.add(key);
      state = applySessionUiStateRequest(state, { action: "add-projects", keys }, 0).state;
      requests++;
      assert.deepEqual(keysOf(buildSessionTree({ ...treeInput, uiState: state }).projects), shown, `${count} projects, after request ${requests}`);
    }
    const after = buildSessionTree({ ...treeInput, uiState: state });
    if (count === 600) {
      assert.equal(requests, 2);
      assert.deepEqual(after.projectKeysToRecord, []);
      assert.deepEqual(state.projectOrder, shown);
    } else {
      // Full: the newest 202 stay unsaved, at the top where they were.
      assert.equal(requests, 2);
      assert.equal(state.projectOrder.length, MAX_PROJECT_ORDER_KEYS);
      assert.deepEqual(after.projectKeysToRecord, shown.slice(0, count + 2 - MAX_PROJECT_ORDER_KEYS));
    }
  }
});

test("a key sent but still unsaved ends the next batch: nothing is saved above it", () => {
  const toRecord = ["/a", "/b", "/c", "/d", "/e"];
  assert.deepEqual(nextProjectKeysToRecord(toRecord, new Set(), 10), toRecord);
  assert.deepEqual(nextProjectKeysToRecord(toRecord, new Set(), 2), ["/d", "/e"]);
  // "/c" was refused or did not fit: "/a" and "/b" would land below it.
  assert.deepEqual(nextProjectKeysToRecord(toRecord, new Set(["/c"]), 10), ["/d", "/e"]);
  assert.deepEqual(nextProjectKeysToRecord(toRecord, new Set(["/e"]), 10), []);
  assert.deepEqual(nextProjectKeysToRecord([], new Set(), 10), []);

  // A refused first save, then a new project: it stays unsaved, at the top.
  const sessions = [
    session("a1", { project: "/work/alpha", modified: BASE + 2 * DAY }),
    session("b1", { project: "/work/beta", modified: BASE + DAY }),
  ];
  const first = buildSessionTree(input({ sessions }));
  const sent = new Set(nextProjectKeysToRecord(first.projectKeysToRecord, new Set(), MAX_SESSION_UI_IDS_PER_REQUEST));
  const later = buildSessionTree(input({ sessions: [...sessions, session("n1", { project: "/work/new", modified: BASE + 3 * DAY })] }));
  assert.deepEqual(names(later), ["new", "alpha", "beta"]);
  assert.deepEqual(nextProjectKeysToRecord(later.projectKeysToRecord, sent, MAX_SESSION_UI_IDS_PER_REQUEST), []);
});

test("a move with more unsaved projects in its band than one request holds saves the bottom ones", () => {
  // Before the first save: 700 projects, none with a place.
  const treeInput = input({ sessions: manyProjects(700) });
  const model = buildSessionTree(treeInput);
  const shown = keysOf(model.projects);
  const add = model.unorderedKeysByBand.other.slice(-MAX_SESSION_UI_IDS_PER_REQUEST);
  // d0650 dragged right after d0600, both among the bottom 500.
  const moved = applySessionUiStateRequest(treeInput.uiState, {
    action: "move-project", projectKey: "/work/d0650", anchorKey: "/work/d0600", position: "after", add,
  }, 0);
  const expected = shown.filter((key) => key !== "/work/d0650");
  expected.splice(expected.indexOf("/work/d0600") + 1, 0, "/work/d0650");
  assert.deepEqual(keysOf(buildSessionTree({ ...treeInput, uiState: moved.state }).projects), expected);
});

test("every drop target, applied with its band's unsaved keys, puts the group where it was dropped", () => {
  const sessions = [
    session("p1s", { project: "/work/p1", modified: BASE }),
    session("a1", { project: "/work/alpha", modified: BASE + DAY }),
    session("a2", { project: "/work/alpha", modified: BASE + 2 * DAY }),
    session("b1", { project: "/work/beta", modified: BASE + 3 * DAY }),
    session("u1", { project: "/work/u1", modified: BASE + 9 * DAY }),
    session("t1", { project: "/work/temp", modified: BASE + 8 * DAY, transient: true }),
    session("u2", { project: "/work/u2", modified: BASE + 7 * DAY }),
  ];
  const treeInput = input({
    sessions,
    uiState: uiState({
      projects: { "/work/p1": pinnedProject(1, "/work/p1"), "/work/p2": pinnedProject(2, "/work/p2"), "/work/p3": pinnedProject(3, "/work/p3") },
      projectOrder: ["/work/p2", "/gone", "/work/beta", "/work/hidden", "/work/alpha", "/work/p1"],
    }),
    groupExpansion: { "/work/alpha": true, "/work/u1": true, "/work/p2": false },
  });
  const model = buildSessionTree(treeInput);
  assert.deepEqual(names(model), ["p3", "p2", "p1", "temp", "u1", "u2", "beta", "alpha"]);
  const offsets = getRowOffsets(model.rows, "desktop");
  const blocks = groupBlocks(model.rows, offsets);
  const height = offsets[offsets.length - 1];
  let drops = 0;
  for (const dragged of model.projects) {
    const band = (projects) => keysOf(projects.filter((project) => project.pinned === dragged.pinned));
    const otherBand = (projects) => keysOf(projects.filter((project) => project.pinned !== dragged.pinned));
    const others = blocks.filter((block) => block.pinned === dragged.pinned && block.key !== dragged.key);
    for (let y = -20; y <= height + 20; y += 3) {
      const drop = groupDropAt(blocks, dragged.key, y);
      // Expected: after every other block of its band whose middle is above the pointer.
      const slot = others.filter((block) => (block.top + block.bottom) / 2 < y).length;
      const expected = others.map((block) => block.key);
      expected.splice(slot, 0, dragged.key);
      if (!drop) {
        assert.deepEqual(band(model.projects), expected, `${dragged.name} at ${y}: null only where it already is`);
        continue;
      }
      drops++;
      const add = model.unorderedKeysByBand[dragged.pinned ? "pinned" : "other"];
      const moved = applySessionUiStateRequest(treeInput.uiState, {
        action: "move-project", projectKey: dragged.key, anchorKey: drop.anchorKey, position: drop.position, add,
      }, 0);
      const after = buildSessionTree({ ...treeInput, uiState: moved.state });
      assert.deepEqual(band(after.projects), expected, `${dragged.name} dropped at ${y}`);
      assert.deepEqual(otherBand(after.projects), otherBand(model.projects), "the other band stays as it was");
    }
  }
  assert.ok(drops > 20);
});

test("group blocks run from each header to the bottom of its last row, with the gaps around them", () => {
  const sessions = [
    session("pin", { project: "/work/alpha", modified: BASE + 9 * DAY }),
    ...Array.from({ length: 8 }, (_, index) => session(`a${index}`, { project: "/work/alpha", modified: BASE + index })),
    session("b1", { project: "/work/beta" }),
  ];
  const model = buildSessionTree(input({
    sessions,
    uiState: uiState({ sessions: { pin: { pinnedAt: 1 } }, projects: { "/work/gamma": pinnedProject(1, "/work/gamma") } }),
    groupExpansion: { "/work/alpha": true },
  }));
  // Spacers open the list, follow the pinned section, part each group from
  // the one above it, open or folded, and come before the footer.
  assert.deepEqual(describeRows(model.rows), [
    "-", "pinned:1", "pinned:pin", "-",
    "group:gamma", "empty",
    "-", "group:alpha", "group:a7", "group:a6", "group:a5", "group:a4", "group:a3", "group:a2", "more:2",
    "-", "group:beta (collapsed)", "-",
    "footer-open",
  ]);
  const offsets = getRowOffsets(model.rows, "desktop");
  // Headers and session rows are 28px: 8 + 28 + 28 + 8 = 72 to the first group.
  // Two neighbours share the spacer between them.
  assert.deepEqual(groupBlocks(model.rows, offsets), [
    { key: "/work/gamma", pinned: true, top: 72, bottom: 128, gapAbove: 8, gapBelow: 8 },
    { key: "/work/alpha", pinned: false, top: 136, bottom: 356, gapAbove: 8, gapBelow: 8 },
    { key: "/work/beta", pinned: false, top: 364, bottom: 392, gapAbove: 8, gapBelow: 8 },
  ]);
  assert.deepEqual(groupBlocks([], [0]), []);
  // The drop line sits mid-spacer: between two groups, or before the footer.
  const blocks = groupBlocks(model.rows, offsets);
  assert.deepEqual(groupDropAt(blocks, "/work/beta", 0), { anchorKey: "/work/alpha", position: "before", lineY: 132 });
  assert.deepEqual(groupDropAt(blocks, "/work/alpha", 1000), { anchorKey: "/work/beta", position: "after", lineY: 396 });
});

test("a drop target stays in the dragged group's band and is null where the group already is", () => {
  // No pinned section: P1 starts the list; a footer spacer of 8px follows C.
  const blocks = [
    { key: "P1", pinned: true, top: 0, bottom: 28, gapAbove: 0, gapBelow: 0 },
    { key: "P2", pinned: true, top: 28, bottom: 56, gapAbove: 0, gapBelow: 0 },
    { key: "A", pinned: false, top: 56, bottom: 134, gapAbove: 0, gapBelow: 0 },
    { key: "B", pinned: false, top: 134, bottom: 162, gapAbove: 0, gapBelow: 0 },
    { key: "C", pinned: false, top: 162, bottom: 276, gapAbove: 0, gapBelow: 8 },
  ];
  assert.equal(groupDropAt(blocks, "A", 100), null, "over itself");
  assert.equal(groupDropAt(blocks, "A", 10), null, "above the band is its top, where A is");
  assert.deepEqual(groupDropAt(blocks, "B", 10), { anchorKey: "A", position: "before", lineY: 56 }, "the pinned projects map to the band's top, the line on their edge");
  assert.deepEqual(groupDropAt(blocks, "A", 1000), { anchorKey: "C", position: "after", lineY: 280 }, "the footer maps to its bottom, the line mid-spacer");
  assert.deepEqual(groupDropAt(blocks, "A", 150), { anchorKey: "B", position: "after", lineY: 162 }, "on the edge between B and C");
  assert.equal(groupDropAt(blocks, "A", 147), null, "not yet past B's middle");
  assert.deepEqual(groupDropAt(blocks, "C", 100), { anchorKey: "A", position: "after", lineY: 134 });
  assert.deepEqual(groupDropAt(blocks, "C", 0), { anchorKey: "A", position: "before", lineY: 56 });
  assert.deepEqual(groupDropAt(blocks, "P1", 500), { anchorKey: "P2", position: "after", lineY: 56 }, "never into the other band");
  assert.deepEqual(groupDropAt(blocks, "P2", -50), { anchorKey: "P1", position: "before", lineY: 3 }, "the line and its 6px dot stay on the list");
  assert.equal(groupDropAt(blocks, "P2", 500), null);
  assert.equal(groupDropAt(blocks.slice(1), "P2", 500), null, "alone in its band");
  assert.equal(groupDropAt(blocks, "missing", 10), null);
  // Under a pinned section, the band's top is mid-spacer too.
  const underPinned = [
    { key: "G1", pinned: false, top: 68, bottom: 96, gapAbove: 8, gapBelow: 0 },
    { key: "G2", pinned: false, top: 96, bottom: 124, gapAbove: 0, gapBelow: 8 },
  ];
  assert.deepEqual(groupDropAt(underPinned, "G2", 0), { anchorKey: "G1", position: "before", lineY: 64 });
  assert.deepEqual(groupDropAt(underPinned, "G1", 1000), { anchorKey: "G2", position: "after", lineY: 128 });
});

test("Move up and Move down swap with the neighbour in the band, and stop at its edges", () => {
  const projects = [
    { key: "P1", pinned: true }, { key: "P2", pinned: true },
    { key: "A", pinned: false }, { key: "B", pinned: false }, { key: "C", pinned: false },
  ];
  assert.equal(adjacentProjectMove(projects, "P1", "up"), null);
  assert.deepEqual(adjacentProjectMove(projects, "P1", "down"), { anchorKey: "P2", position: "after" });
  assert.equal(adjacentProjectMove(projects, "P2", "down"), null, "the pinned band ends here");
  assert.equal(adjacentProjectMove(projects, "A", "up"), null, "the others start here");
  assert.deepEqual(adjacentProjectMove(projects, "B", "up"), { anchorKey: "A", position: "before" });
  assert.deepEqual(adjacentProjectMove(projects, "B", "down"), { anchorKey: "C", position: "after" });
  assert.equal(adjacentProjectMove(projects, "C", "down"), null);
  assert.equal(adjacentProjectMove(projects, "missing", "up"), null);
});

test("auto-scroll speeds up toward an edge and is still in the middle", () => {
  assert.equal(autoScrollDelta(300, 100, 500, 32, 14), 0);
  assert.equal(autoScrollDelta(132, 100, 500, 32, 14), 0, "the band's inner edge");
  assert.equal(autoScrollDelta(120, 100, 500, 32, 14), -6);
  assert.equal(autoScrollDelta(100, 100, 500, 32, 14), -14);
  assert.equal(autoScrollDelta(20, 100, 500, 32, 14), -14, "full speed above the list");
  assert.equal(autoScrollDelta(480, 100, 500, 32, 14), 6);
  assert.equal(autoScrollDelta(900, 100, 500, 32, 14), 14, "full speed below it");
  assert.equal(autoScrollDelta(20, 0, 40, 32, 14), 0, "a short list's bands share its middle");
  assert.equal(autoScrollDelta(1, 0, 40, 32, 14), -14);
  assert.equal(autoScrollDelta(Number.NaN, 100, 500, 32, 14), 0);
  assert.equal(autoScrollDelta(120, 100, 100, 32, 14), 0, "no box");
});

test("the drag ghost follows the pointer and moves only to keep clear of it and of the drop line", () => {
  // A list visible from 100 to 500, a 22px ghost, 8px from the line.
  const place = (pointerY, lineY, pointerGap = 8) => ghostTopFor({ pointerY, lineY, ghostHeight: 22, pointerGap, lineGap: 8, minTop: 100, maxTop: 478 });
  assert.equal(place(300, null), 270, "no drop target: its bottom 8px above the pointer");
  assert.equal(place(300, 310), 270, "a line below the pointer is never in the way above it");
  // A line far from the pointer, above or below, leaves the ghost by the pointer.
  for (const lineY of [110, 150, 230, 400, 470]) assert.equal(place(300, lineY), 270, `line at ${lineY}`);
  for (let pointerY = 170; pointerY <= 300; pointerY += 10) {
    assert.equal(place(pointerY, 132), pointerY - 30, `pointer at ${pointerY}, the line well above it`);
  }
  // A line just above the pointer: above the line, the nearest top clear of it.
  assert.equal(place(300, 290), 260);
  assert.equal(place(140, 132), 102, "as close above the line as it gets");
  assert.equal(place(300, 290, 28), 250, "a finger's larger gap already clears it");
  assert.equal(place(300, 260, 28), 230);
  // Near the top there is no room above: below the pointer, and below a line just under it.
  assert.equal(place(120, 104), 128, "below the pointer");
  assert.equal(place(110, 126), 134, "below the line just under the pointer");
  assert.equal(place(130, 100), 138, "no room above a line at the very top");
  assert.equal(place(130, null), 100, "exactly enough room above");
  assert.equal(place(129, null), 137);
  // A line scrolled out of view cannot be covered: the pointer alone counts.
  assert.equal(place(150, 60), 120, "a line above the visible top");
  assert.equal(place(450, 560), 420, "a line below the visible bottom");
  // Kept in the list: a pointer past either end of it.
  assert.equal(place(620, null), 478, "the pointer past the bottom");
  assert.equal(place(490, 497), 460, "a line at the bottom still has the ghost above it");
  assert.equal(place(80, 103), 111, "the pointer over the pinned section: under the band's first line");
  assert.equal(place(40, null), 100, "the pointer above the list");
});

test("the drag ghost uses the room beside the pointer before covering anything", () => {
  const place = (pointerY, lineY, minTop, maxTop) => ghostTopFor({ pointerY, lineY, ghostHeight: 22, pointerGap: 8, lineGap: 8, minTop, maxTop });
  // A short list (100..320) and a tall block: below the pointer, far from the line at its bottom.
  assert.equal(place(110, 300, 100, 298), 118);
  // The pointer near the bottom, the line near the top (a block past "show more"): above the pointer.
  assert.equal(place(790, 110, 100, 778), 760);
  // Too short for both: over the pointer rather than the line.
  assert.equal(place(105, 140, 100, 130), 100);
  // Nothing in the list clear of the line: kept in it, by the pointer.
  assert.equal(place(105, 112, 100, 110), 100);
  assert.equal(place(105, null, 100, 90), 100, "a list shorter than the ghost keeps its top");
});

// The recent list's days are the viewer's local ones: built from local dates.
const TODAY = new Date(2026, 9, 15).getTime();
const HOUR = 3_600_000;
function recentInput(overrides = {}) {
  return { today: TODAY, collapsed: new Set(), ...overrides };
}

test("the recent list puts every project's families in one list, newest first, under date sections", () => {
  const sessions = [
    session("t1", { modified: TODAY + 9 * HOUR }),
    session("t2", { project: "/work/beta", modified: TODAY + 10 * HOUR }),
    session("y1", { modified: TODAY - 2 * HOUR }),
    session("w1", { project: "/work/beta", modified: new Date(2026, 9, 9, 12).getTime() }),
    session("e1", { modified: new Date(2026, 9, 7, 23).getTime() }),
    session("p1", { modified: TODAY - 20 * DAY }),
    session("arch", { modified: TODAY - 30 * DAY }),
  ];
  const state = uiState({ sessions: { p1: { pinnedAt: TODAY }, arch: { archivedAt: TODAY } } });
  const model = buildSessionTree(input({ sessions, uiState: state, listMode: "recent", recent: recentInput() }));
  assert.deepEqual(describeRows(model.rows), [
    "-",
    "pinned:1", "pinned:p1", "-",
    "today:2", "recent:t2", "recent:t1", "-",
    "yesterday:1", "recent:y1", "-",
    "week:1", "recent:w1", "-",
    "earlier:1", "recent:e1", "-",
    "footer-open", "archived:1",
  ]);
  const t2 = model.rows.find((row) => row.key === "session:recent:t2");
  assert.equal(t2.project.name, "beta", "a recent row carries its project, for its right column");
  // The groups are still worked out: the project order is saved from them.
  assert.deepEqual(model.projects.map((project) => project.name), ["beta", "alpha"]);
  assert.deepEqual(new Set(model.rows.map((row) => row.key)).size, model.rows.length, "row keys are unique");

  // Folded sections keep their header, counts for the dots and all.
  const folded = buildSessionTree(input({
    sessions,
    uiState: state,
    runningIds: new Set(["y1"]),
    unreadIds: new Set(["w1"]),
    listMode: "recent",
    recent: recentInput({ collapsed: new Set(["today", "week"]) }),
  }));
  assert.deepEqual(describeRows(folded.rows).slice(4, 11), ["today:3 (collapsed 1/0/0)", "-", "week:1 (collapsed 0/0/1)", "-", "earlier:1", "recent:e1", "-"]);
});

test("running families lead the recent list by creation time, and never move while their messages come in", () => {
  const rows = (sessions, runningIds) => describeRows(buildSessionTree(input({
    sessions,
    runningIds,
    listMode: "recent",
    recent: recentInput(),
  })).rows).filter((row) => row.startsWith("recent:") || /^(today|yesterday|week|earlier):/.test(row));
  const list = (aModified, bModified) => [
    session("a", { created: iso(TODAY - 2 * DAY), modified: aModified }),
    session("b", { created: iso(TODAY - DAY), modified: bModified }),
    session("idle", { created: iso(TODAY), modified: TODAY + 10 * HOUR }),
    session("old", { created: iso(TODAY - 9 * DAY), modified: TODAY - 9 * DAY }),
  ];
  const running = new Set(["a", "b"]);
  // Running on top, newest created first, even above a newer idle one.
  assert.deepEqual(rows(list(TODAY + 8 * HOUR, TODAY + 7 * HOUR), running), ["today:3", "recent:b", "recent:a", "recent:idle", "earlier:1", "recent:old"]);
  assert.deepEqual(rows(list(TODAY + 11 * HOUR, TODAY + 7 * HOUR), running), ["today:3", "recent:b", "recent:a", "recent:idle", "earlier:1", "recent:old"], "a's new message does not move it");
  // a ends: its last message is its activity, the newest of the idle ones.
  assert.deepEqual(rows(list(TODAY + 11 * HOUR, TODAY + 7 * HOUR), new Set(["b"])), ["today:3", "recent:b", "recent:a", "recent:idle", "earlier:1", "recent:old"]);
  // A run in an old session is today's, on top: it is active now.
  assert.deepEqual(rows(list(TODAY + 8 * HOUR, TODAY + 7 * HOUR), new Set(["old"])), ["today:4", "recent:old", "recent:idle", "recent:a", "recent:b"]);
  // A subagent's run is its family's.
  const family = [session("r", { modified: TODAY - 9 * DAY }), subagent("r-sub", "r", { modified: TODAY - 9 * DAY }), session("idle", { modified: TODAY + HOUR })];
  assert.deepEqual(rows(family, new Set(["r-sub"])), ["today:2", "recent:r", "recent:idle"]);
});

test("date sections follow the viewer's calendar days", () => {
  const at = (modified, runningIds = new Set()) => recentSectionOf(familyOf([session("s", { modified })], "s"), runningIds, TODAY);
  assert.equal(startOfLocalDay(TODAY + 13 * HOUR + 5), TODAY);
  assert.equal(at(TODAY), "today");
  assert.equal(at(TODAY + 2 * DAY), "today", "a time past now (another clock) is today's");
  assert.equal(at(TODAY - 1), "yesterday");
  assert.equal(at(new Date(2026, 9, 14).getTime()), "yesterday");
  assert.equal(at(new Date(2026, 9, 14).getTime() - 1), "week");
  assert.equal(at(new Date(2026, 9, 8).getTime()), "week");
  assert.equal(at(new Date(2026, 9, 8).getTime() - 1), "earlier");
  assert.equal(at(TODAY - 30 * DAY, new Set(["s"])), "today", "running");
  const unparsable = familyOf([session("s", { modified: TODAY })], "s");
  assert.equal(recentSectionOf({ ...unparsable, latestModified: "not a date" }, new Set(), TODAY), "earlier", "an unparsable time");
});

test("the open session's row in the recent list, with its folded date section", () => {
  const sessions = [session("t1", { modified: TODAY + HOUR }), session("e1", { modified: TODAY - 30 * DAY }), session("p1", { modified: TODAY })];
  const state = uiState({ sessions: { p1: { pinnedAt: TODAY } } });
  const at = (sessionId, recent = recentInput()) => locateSessionRow(input({ sessions, uiState: state, listMode: "recent", recent }), sessionId);
  assert.deepEqual(at("t1"), { rowKey: "session:recent:t1", projectKey: "/work/alpha", unfoldPinned: false, unfoldGroup: false, unfoldRecent: null });
  assert.equal(at("e1", recentInput({ collapsed: new Set(["earlier"]) })).unfoldRecent, "earlier");
  assert.equal(at("e1", recentInput({ collapsed: new Set(["today"]) })).unfoldRecent, null, "another section's fold");
  assert.equal(at("p1").rowKey, "session:pinned:p1", "a pinned family stays in the pinned section");
  // A group's fold means nothing in the recent list.
  assert.equal(locateSessionRow(input({ sessions, uiState: state, listMode: "recent", recent: recentInput(), groupExpansion: { "/work/alpha": false } }), "t1").unfoldGroup, false);
});
