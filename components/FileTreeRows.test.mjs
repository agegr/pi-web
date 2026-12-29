import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { TreeNode } = await jiti.import("./FileExplorer.tsx");

function renderFolder(count, expanded = []) {
  const children = Array.from({ length: count }, (_, i) => ({
    name: `f${i}`, fullPath: `/repo/big/f${i}`, isDir: expanded.includes(i), size: 0, loaded: true, children: [],
  }));
  return renderToStaticMarkup(React.createElement(TreeNode, {
    node: { name: "big", fullPath: "/repo/big", isDir: true, size: 0, loaded: true, children },
    depth: 0,
    cwd: "/repo",
    onOpenFile() {},
    expandedPaths: new Set(["/repo/big", ...expanded.map((i) => `/repo/big/f${i}`)]),
    onToggleExpanded() {},
    highlightedPaths: new Set(),
    gitStatusByPath: new Map(),
    changedDirectoryPaths: new Set(),
    t: (key) => key,
  }));
}

const rows = (html) => (html.match(/class="file-tree-row"/g) ?? []).length - 1;
const spacedRows = (html) => [...html.matchAll(/height:calc\((\d+) \* var\(--row-height-compact\)\)/g)]
  .reduce((sum, [, count]) => sum + Number(count), 0);

test("a folder of a few hundred files renders every row", () => {
  const html = renderFolder(300);
  assert.equal(rows(html), 300);
  assert.equal(spacedRows(html), 0);
});

test("a large folder renders its first rows and keeps the height of the rest", () => {
  const html = renderFolder(5153);
  assert.equal(rows(html), 100);
  assert.equal(spacedRows(html), 5053);
});

test("a group with an open folder stays rendered, since it is higher than its rows", () => {
  const html = renderFolder(1000, [450]);
  assert.equal(rows(html), 200);
  assert.equal(spacedRows(html), 800);
});
