import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { BranchNavigator, buildActivePath, compressChain, hasSessionBranches, rowEntryLabels, selectTopLevelBranches } = await jiti.import("./BranchNavigator.tsx");
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");

const msg = (id, role, text) => ({ type: "message", id, parentId: null, timestamp: "t", message: { role, content: text } });
const info = (id) => ({ type: "session_info", id, parentId: null, timestamp: "t", name: "x" });
const model = (id) => ({ type: "model_change", id, parentId: null, timestamp: "t", provider: "test", modelId: "test" });
const node = (entry, children = []) => ({ entry, children });

test("compressChain labels a chain by its first message entry", () => {
  const chain = node(msg("u1", "user", "原问题"), [node(msg("a1", "assistant", "回答"))]);
  const { labelEntry, node: rep } = compressChain(chain);
  assert.equal(labelEntry.id, "u1");
  assert.equal(rep.entry.id, "a1");
});

test("compressChain skips non-message entries such as session_info", () => {
  const chain = node(info("s1"), [node(msg("u1", "user", "原始问题"), [node(msg("a1", "assistant", "答"))])]);
  const { labelEntry, node: rep, skipped } = compressChain(chain);
  assert.equal(labelEntry.id, "u1");
  assert.equal(rep.entry.id, "a1");
  assert.equal(skipped, 2);
});

test("compressChain labels a projected chain by its preview but selects its representative", () => {
  const representative = {
    entry: msg("a1", "assistant", "回答"),
    children: [],
    compressedEntryIds: ["u1"],
    branchPreview: { role: "user", text: "原始问题" },
  };
  const chain = node(info("s1"), [representative]);
  const { branchPreview, node: rep, skipped } = compressChain(chain);
  assert.deepEqual(branchPreview, { role: "user", text: "原始问题" });
  assert.equal(rep.entry.id, "a1");
  assert.equal(skipped, 2);
});

test("compressChain falls back to the chain end when no message entry exists", () => {
  const chain = node(info("s1"), [node(info("s2"))]);
  const { labelEntry } = compressChain(chain);
  assert.equal(labelEntry.id, "s2");
});

test("selectTopLevelBranches returns all roots for multi-root trees", () => {
  const r1 = node(msg("u1", "user", "第一问"));
  const r2 = node(msg("u1b", "user", "第一问改"));
  assert.deepEqual(selectTopLevelBranches([r1, r2]).map((n) => n.entry.id), ["u1", "u1b"]);
});

test("selectTopLevelBranches returns children of the first branching node", () => {
  const b1 = node(msg("u2", "user", "分支一"));
  const b2 = node(msg("u2b", "user", "分支二"));
  const root = node(msg("u1", "user", "第一问"), [node(msg("a1", "assistant", "答"), [b1, b2])]);
  assert.deepEqual(selectTopLevelBranches([root]).map((n) => n.entry.id), ["u2", "u2b"]);
});

test("selectTopLevelBranches returns empty for a linear session", () => {
  const root = node(msg("u1", "user", "第一问"), [node(msg("a1", "assistant", "答"))]);
  assert.deepEqual(selectTopLevelBranches([root]), []);
});

test("hasSessionBranches distinguishes linear sessions from branched sessions", () => {
  const linear = node(msg("u1", "user", "第一问"), [node(msg("a1", "assistant", "答"))]);
  const branched = node(msg("u1", "user", "第一问"), [
    node(msg("a1", "assistant", "答"), [
      node(msg("u2", "user", "分支一")),
      node(msg("u2b", "user", "分支二")),
    ]),
  ]);

  assert.equal(hasSessionBranches([]), false);
  assert.equal(hasSessionBranches([linear]), false);
  assert.equal(hasSessionBranches([branched]), true);
  assert.equal(hasSessionBranches([linear, branched]), true);
});

test("selectTopLevelBranches works on preview-only server projections", () => {
  const arm1 = {
    entry: msg("a2", "assistant", "答一"),
    children: [],
    compressedEntryIds: ["s1", "u2"],
    branchPreview: { role: "user", text: "分支一" },
  };
  const arm2 = {
    entry: msg("a2b", "assistant", "答二"),
    children: [],
    compressedEntryIds: ["u2b"],
    branchPreview: { role: "user", text: "分支二" },
  };
  const branchPoint = { entry: msg("a1", "assistant", "答"), children: [arm1, arm2] };
  const root = { entry: msg("u1", "user", "第一问"), children: [branchPoint] };
  const topLevel = selectTopLevelBranches([root]);
  assert.deepEqual(topLevel.map((n) => n.entry.id), ["a2", "a2b"]);
  assert.deepEqual(compressChain(topLevel[0]).branchPreview, { role: "user", text: "分支一" });
  assert.equal(compressChain(topLevel[0]).node.entry.id, "a2");
});

test("multi-root metadata chains use their user previews and assistant representatives", () => {
  const r1 = node(model("m1"), [{
    entry: msg("a1", "assistant", "回答一"),
    children: [],
    compressedEntryIds: ["u1"],
    branchPreview: { role: "user", text: "第一问" },
  }]);
  const r2 = node(info("s2"), [{
    entry: msg("a2", "assistant", "回答二"),
    children: [],
    compressedEntryIds: ["u2"],
    branchPreview: { role: "user", text: "第二问" },
  }]);
  const topLevel = selectTopLevelBranches([r1, r2]);
  assert.deepEqual(topLevel.map((n) => compressChain(n).branchPreview.text), ["第一问", "第二问"]);
  assert.deepEqual(topLevel.map((n) => compressChain(n).node.entry.id), ["a1", "a2"]);
});

// --- #509 regression: recursive tree consumption overflowed the stack on a
// linear session (depth == entry count). The iterative rewrite must survive a
// chain far deeper than V8's call-stack limit.

// Build a linear chain of `n` nodes (each child is the previous one).
function linearTree(n) {
  const nodes = [];
  let prev = null;
  for (let i = 0; i < n; i++) {
    const entry = { type: "message", id: `e${i}`, parentId: prev, timestamp: "t", message: { role: "user", content: `m${i}` } };
    nodes.push({ entry, children: [] });
    if (prev) nodes[nodes.length - 2].children = [nodes[nodes.length - 1]];
    prev = `e${i}`;
  }
  return nodes[0];
}

test("buildActivePath finds the leaf on a 6000-deep linear chain without a stack overflow", () => {
  const root = linearTree(6000);
  const path = buildActivePath([root], "e5999");
  assert.equal(path.size, 6000);
  assert.ok(path.has("e0"));
  assert.ok(path.has("e5999"));
});

test("hasSessionBranches reports false for a linear chain (no branching) and true otherwise", () => {
  assert.equal(hasSessionBranches([linearTree(5000)]), false);
  const root = linearTree(3);
  root.children[0].children[0].children = [
    { entry: { type: "message", id: "b1", parentId: "e2", timestamp: "t", message: { role: "user", content: "x" } }, children: [] },
    { entry: { type: "message", id: "b2", parentId: "e2", timestamp: "t", message: { role: "user", content: "y" } }, children: [] },
  ];
  assert.equal(hasSessionBranches([root]), true);
  assert.equal(hasSessionBranches([root]), true);
});

test("hasSessionBranches reports true for multiple root nodes (a branch from the first message)", () => {
  // Each root has a single child, so no node.children.length > 1 — only the
  // multiple-root shape makes this a branch.
  const r1 = { entry: { type: "message", id: "r1", parentId: null, timestamp: "t", message: { role: "user", content: "a" } }, children: [] };
  const r2 = { entry: { type: "message", id: "r2", parentId: null, timestamp: "t", message: { role: "user", content: "b" } }, children: [] };
  assert.equal(hasSessionBranches([r1, r2]), true);
});

test("compressChain never labels a branch with a transcript system message", () => {
  // Pi >= 0.86 roots new sessions at a system message holding the prompt.
  const system = { type: "message", id: "sys", parentId: null, timestamp: "t", message: { role: "system", content: "", sections: { preamble: "You are an expert coding assistant." } } };
  const chain = node(system, [node(msg("u1", "user", "原始问题"), [node(msg("a1", "assistant", "答"))])]);
  const { labelEntry, node: rep, skipped } = compressChain(chain);
  assert.equal(labelEntry.id, "u1");
  assert.equal(rep.entry.id, "a1");
  assert.equal(skipped, 2);
});

test("a locked navigator keeps the tree readable but offers no branch to switch to", () => {
  const tree = [node(msg("u1", "user", "question"), [
    node(msg("a1", "assistant", "first answer")),
    node(msg("a2", "assistant", "second answer")),
  ])];
  const render = (locked) => renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(BranchNavigator, {
      tree,
      activeLeafId: "a1",
      onLeafChange() {},
      open: true,
      hasSession: true,
      locked,
    }),
  ));
  const lockedNotice = enLocale.messages["i18n.branchesLockedWhileRunning"].replace("'", "&#x27;");

  const unlocked = render(false);
  assert.match(unlocked, /second answer/);
  assert.equal((unlocked.match(/cursor:pointer/g) ?? []).length, 3);
  assert.doesNotMatch(unlocked, new RegExp(lockedNotice));
  // Each branch is a button, so Tab reaches it and Enter switches to it.
  assert.equal((unlocked.match(/<button/g) ?? []).length, 3);
  assert.doesNotMatch(unlocked, /disabled/);

  const locked = render(true);
  assert.equal((locked.match(/disabled/g) ?? []).length, 2);
  assert.match(locked, /second answer/);
  assert.match(locked, new RegExp(lockedNotice));
  // Only the panel header stays clickable; branch rows are not.
  assert.equal((locked.match(/cursor:pointer/g) ?? []).length, 1);
  assert.equal((locked.match(/cursor:default/g) ?? []).length, 2);
});

test("a branch label cut at 40 characters never cuts an emoji in half", () => {
  // 39 letters, then an emoji whose two UTF-16 halves straddle the 40th place.
  const long = `${"x".repeat(39)}\u{1F680} and more`;
  const tree = [node(msg("u1", "user", "question"), [
    node(msg("a1", "assistant", "first answer")),
    node(msg("a2", "assistant", long)),
  ])];
  const html = renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(BranchNavigator, {
      tree,
      activeLeafId: "a1",
      onLeafChange() {},
      open: true,
      hasSession: true,
    }),
  ));
  assert.match(html, new RegExp(`${"x".repeat(39)}\u{1F680}\u2026`, "u"));
  assert.doesNotMatch(html, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

test("a row stands for every entry of its chain, the server's folded ones included", () => {
  const arm = {
    entry: msg("a2", "assistant", "答一"),
    children: [],
    compressedEntryIds: ["s1", "u2"],
    branchPreview: { role: "user", text: "分支一" },
  };
  const chain = node(info("s0"), [arm]);
  assert.deepEqual(compressChain(chain).entryIds, ["s0", "s1", "u2", "a2"]);
  assert.deepEqual(rowEntryLabels(["s0", "s1", "u2", "a2"], { a2: "end", u2: "start", other: "elsewhere" }), ["start", "end"]);
  assert.deepEqual(rowEntryLabels(["s0"], undefined), []);
});

test("a branch row shows the labels of the entries it stands for, as /tree does", () => {
  const tree = [node(msg("u1", "user", "question"), [
    {
      entry: msg("a1", "assistant", "first answer"),
      children: [],
      compressedEntryIds: ["u2"],
      branchPreview: { role: "user", text: "first follow-up" },
    },
    node(msg("a2", "assistant", "second answer")),
  ])];
  const render = (labels) => renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(BranchNavigator, {
      tree,
      activeLeafId: "a1",
      onLeafChange() {},
      open: true,
      hasSession: true,
      labels,
    }),
  ));

  const html = render({ u2: "folded entry", a2: "second", u1: "trunk" });
  const rows = html.split("data-branch-entry-labels").slice(1);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /folded entry/);
  assert.match(rows[0], /first follow-up/);
  assert.match(rows[1], /second/);
  // The trunk above the first branch point has no row, and no row takes its label.
  assert.doesNotMatch(html, /trunk/);
  assert.match(html, /title="Label: folded entry"/);

  assert.doesNotMatch(render(undefined), /data-branch-entry-labels/);
});

test("a summary tree that keeps only the leaf's and the labeled folded ids draws the same panel", async () => {
  const { projectTreeForResponse, toSummaryTree } = await jiti.import("@/lib/project-tree.ts");
  const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");
  const manager = SessionManager.inMemory("/tmp");
  const say = (role, text) => manager.appendMessage(role === "user"
    ? { role, content: text, timestamp: 1 }
    : { role, content: [{ type: "text", text }], stopReason: "stop", timestamp: 1 });
  for (let i = 0; i < 300; i++) say(i % 2 ? "assistant" : "user", `trunk ${i}`);
  const fork = manager.getLeafId();
  for (let i = 0; i < 300; i++) say(i % 2 ? "user" : "assistant", `first arm ${i}`);
  const firstArm = manager.getEntries().slice(-300).map((entry) => entry.id);
  manager.branch(fork);
  for (let i = 0; i < 200; i++) say(i % 2 ? "user" : "assistant", `second arm ${i}`);
  const projected = projectTreeForResponse(manager.getTree());
  const whole = toSummaryTree(projected);

  const render = (tree, activeLeafId, labels) => renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(BranchNavigator, { tree, activeLeafId, onLeafChange() {}, open: true, hasSession: true, labels }),
  ));
  const labelSets = [undefined, { [firstArm[10]]: "mid arm", [firstArm[0]]: "arm start" }];
  for (const labels of labelSets) {
    for (const leafId of [manager.getLeafId(), firstArm.at(-1), firstArm[120], fork, null]) {
      const kept = toSummaryTree(projected, { keepEntryId: (id) => id === leafId || Boolean(labels?.[id]) });
      assert.equal(render(kept, leafId, labels), render(whole, leafId, labels));
    }
  }
  const kept = toSummaryTree(projected, { keepEntryId: () => false });
  assert.ok(JSON.stringify(kept).length * 3 < JSON.stringify(whole).length);
});
