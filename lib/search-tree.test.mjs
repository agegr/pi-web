import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./search-tree.ts");
}

function names(nodes) {
  return nodes.map((node) => node.name);
}

test("groups flat paths into directories with files at the root level", async () => {
  const { buildSearchTree } = await loadSubject();
  const tree = buildSearchTree([
    "components/FileExplorer.tsx",
    "components/SessionSidebar.tsx",
    "lib/paths.ts",
    "README.md",
  ]);

  assert.deepEqual(names(tree), ["components", "lib", "README.md"]);

  const components = tree[0];
  assert.equal(components.isDir, true);
  assert.equal(components.path, "components");
  assert.deepEqual(names(components.children), ["FileExplorer.tsx", "SessionSidebar.tsx"]);
  assert.equal(components.children[0].isDir, false);
  assert.equal(components.children[0].path, "components/FileExplorer.tsx");

  assert.equal(tree[2].name, "README.md");
  assert.equal(tree[2].isDir, false);
  assert.deepEqual(tree[2].children, []);
});

test("builds arbitrarily deep nesting", async () => {
  const { buildSearchTree } = await loadSubject();
  const tree = buildSearchTree(["app/api/files/[...path]/route.ts"]);

  const [app] = tree;
  assert.deepEqual(names(tree), ["app"]);
  const [api] = app.children;
  const [files] = api.children;
  const [bracketDir] = files.children;
  assert.deepEqual([api.name, files.name, bracketDir.name], ["api", "files", "[...path]"]);
  for (const dir of [app, api, files, bracketDir]) assert.equal(dir.isDir, true);
  assert.deepEqual(names(bracketDir.children), ["route.ts"]);
  assert.equal(bracketDir.children[0].isDir, false);
});

test("sorts directories before files and alphabetically within each level", async () => {
  const { buildSearchTree } = await loadSubject();
  const tree = buildSearchTree([
    "z.txt",
    "a/b/c.ts",
    "a/b/d.ts",
    "m/n.ts",
    "a/a.ts",
    "b/x.ts",
  ]);

  assert.deepEqual(names(tree), ["a", "b", "m", "z.txt"]);

  const a = tree[0];
  // Directory "b" (from a/b/*) sorts before file "a.ts"
  assert.deepEqual(names(a.children), ["b", "a.ts"]);
  assert.deepEqual(names(a.children[0].children), ["c.ts", "d.ts"]);

  const b = tree[1];
  assert.deepEqual(names(b.children), ["x.ts"]);
});

test("the first file shown is the topmost one outside closed folders", async () => {
  const { buildSearchTree, firstShownFile } = await loadSubject();
  const tree = buildSearchTree(["src/server/router.ts", "src/router.md", "router.ts", "docs/router.md"]);
  // Folders come first, so the topmost file sits inside the first open one.
  assert.equal(firstShownFile(tree, () => true)?.path, "docs/router.md");
  assert.equal(firstShownFile(tree, (folder) => folder.path !== "docs")?.path, "src/server/router.ts");
  assert.equal(firstShownFile(tree, (folder) => folder.path === "src")?.path, "src/router.md");
  assert.equal(firstShownFile(tree, () => false)?.path, "router.ts");
  assert.equal(firstShownFile(buildSearchTree(["a/b.ts"]), () => false), null);
  assert.equal(firstShownFile([], () => true), null);
});

test("deduplicates repeated paths", async () => {
  const { buildSearchTree } = await loadSubject();
  const tree = buildSearchTree(["a/b.ts", "a/b.ts", "a/b.ts"]);
  assert.deepEqual(names(tree), ["a"]);
  assert.deepEqual(names(tree[0].children), ["b.ts"]);
});

test("returns an empty tree for empty input", async () => {
  const { buildSearchTree } = await loadSubject();
  assert.deepEqual(buildSearchTree([]), []);
});

test("treats a lone segment as a root file, not a directory", async () => {
  const { buildSearchTree } = await loadSubject();
  const tree = buildSearchTree(["single.txt"]);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].isDir, false);
  assert.equal(tree[0].path, "single.txt");
  assert.deepEqual(tree[0].children, []);
});

test("orders names by their numbers and case-blind, with one order for names it holds equal", async () => {
  const { buildSearchTree, compareFileNames } = await loadSubject();
  const tree = buildSearchTree(["steps/step10.md", "steps/step2.md", "steps/step1.md", "steps/Step3.md", "zeta/a.md", "Alpha.md", "beta.md"]);
  assert.deepEqual(names(tree), ["steps", "zeta", "Alpha.md", "beta.md"]);
  assert.deepEqual(names(tree[0].children), ["step1.md", "step2.md", "Step3.md", "step10.md"]);

  // README and readme, or 1, 01 and 001, are one name to the collator: the
  // code units decide, so either input order lists them the same way.
  for (const input of [["readme", "README", "1", "01", "001", "10", "2"], ["2", "10", "001", "01", "1", "README", "readme"]]) {
    assert.deepEqual([...input].sort(compareFileNames), ["001", "01", "1", "2", "10", "README", "readme"]);
  }
});
