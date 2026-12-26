import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { buildFileMenuItems, changedFileNode } = await jiti.import("./FileExplorer.tsx");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const { translateMessage } = await jiti.import("@/lib/i18n/format.ts");
const { dropDeletedFileTabs } = await jiti.import("./file-tab-state.ts");

const t = (key, params) => translateMessage("en", key, { en: enLocale.messages }, params);

function makeOptions(node, overrides = {}) {
  return {
    node,
    cwd: "/repo",
    t,
    onAtMention() {},
    onCopyPath() {},
    onDownload() {},
    fileManager: null,
    onRevealFailure() {},
    onRename() {},
    onNewFolder() {},
    onDelete() {},
    ...overrides,
  };
}

test("file menu includes Copy absolute path with shortcut C and passes the full path", () => {
  const copied = [];
  const items = buildFileMenuItems(makeOptions(
    { name: "index.ts", fullPath: "/repo/src/index.ts", isDir: false },
    { onCopyPath: (path) => copied.push(path) },
  ));
  const ids = items.map((item) => item.id);
  assert.deepEqual(ids, ["mention", "copy-path", "download", "separator-edit", "rename", "separator-delete", "delete"]);

  const copyItem = items.find((item) => item.id === "copy-path");
  assert.equal(copyItem.label, "Copy absolute path");
  assert.equal(copyItem.shortcut, "C");

  copyItem.onSelect({ shiftKey: false, keepOpen() {} });
  assert.deepEqual(copied, ["/repo/src/index.ts"]);
});

test("folder menu also includes Copy absolute path and works without onAtMention", () => {
  const copied = [];
  const items = buildFileMenuItems(makeOptions(
    { name: "src", fullPath: "/repo/src", isDir: true },
    { onAtMention: undefined, onCopyPath: (path) => copied.push(path) },
  ));
  const ids = items.map((item) => item.id);
  assert.deepEqual(ids, ["copy-path", "separator-edit", "rename", "new-folder", "separator-delete", "delete"]);

  const copyItem = items.find((item) => item.id === "copy-path");
  copyItem.onSelect({ shiftKey: false, keepOpen() {} });
  assert.deepEqual(copied, ["/repo/src"]);
});

test("a changed file's menu leaves out what its row cannot do", () => {
  const node = { name: "index.ts", fullPath: "/repo/src/index.ts", isDir: false };
  const ids = (overrides) => buildFileMenuItems(makeOptions(node, overrides)).map((item) => item.id);
  const fileManager = { label: "Show in Finder", reveal: async () => null };
  const change = { onDownload: undefined, onRename: undefined };
  assert.deepEqual(ids({ ...change, fileManager }), ["mention", "copy-path", "reveal", "separator-delete", "delete"]);
  // Deleted on disk: only its path is left.
  assert.deepEqual(ids({ ...change, onDelete: undefined }), ["mention", "copy-path"]);
});

test("a changed file on Windows is named as its open tab is, so a delete closes it", () => {
  const node = changedFileNode({ filePath: "C:\\repo\\src\\a.ts" });
  assert.deepEqual([node.name, node.fullPath, node.isDir], ["a.ts", "C:/repo/src/a.ts", false]);
  const tab = { id: "file:C:/repo/src/a.ts", filePath: "C:/repo/src/a.ts", label: "a.ts" };
  assert.deepEqual(dropDeletedFileTabs([tab], node.fullPath), []);
  assert.equal(changedFileNode({ filePath: "/repo/src/a.ts" }).fullPath, "/repo/src/a.ts");
});
