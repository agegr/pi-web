import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { planMovedFolderLink } = await createJiti(import.meta.url).import("./moved-folder.ts");

function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-moved-folder-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the old path becomes a link to the new folder, subfolders included", (t) => {
  const dir = scratch(t);
  mkdirSync(join(dir, "new name", "sub"), { recursive: true });
  const link = planMovedFolderLink(join(dir, "old"), join(dir, "new name"));
  assert.equal(existsSync(join(dir, "old")), false, "planning writes nothing");
  link.create();
  assert.equal(realpathSync(join(dir, "old", "sub")), join(dir, "new name", "sub"));
});

test("a project moved a second time links the end of the chain and replaces no link", (t) => {
  const dir = scratch(t);
  mkdirSync(join(dir, "b"));
  symlinkSync(join(dir, "b"), join(dir, "a"), "junction");
  renameSync(join(dir, "b"), join(dir, "c"));
  const link = planMovedFolderLink(join(dir, "a"), join(dir, "c"));
  assert.equal(link.path, join(dir, "b"));
  link.create();
  assert.equal(realpathSync(join(dir, "a")), join(dir, "c"));
  assert.ok(lstatSync(join(dir, "a")).isSymbolicLink());
  assert.equal(join(readlinkSync(join(dir, "a"))), join(dir, "b"));
});

test("refusals leave the disk as it was", (t) => {
  const dir = scratch(t);
  const refused = (cwd, target, code) => assert.throws(() => planMovedFolderLink(cwd, target), (error) => error.code === code, code);
  mkdirSync(join(dir, "new"));
  writeFileSync(join(dir, "file"), "");
  refused(join(dir, "old"), join(dir, "nowhere"), "cwd-invalid");
  refused(join(dir, "old"), join(dir, "file"), "cwd-invalid");
  refused(join(dir, "new"), join(dir, "new"), "cwd-exists");
  refused(join(dir, "file"), join(dir, "new"), "cwd-exists");
  refused(join(dir, "gone", "old"), join(dir, "new"), "parent-missing");
  // A link that leads back to itself has no missing end.
  symlinkSync(join(dir, "loop"), join(dir, "loop"), "junction");
  refused(join(dir, "loop"), join(dir, "new"), "cwd-exists");
  // `<repo>-worktrees/<dir>` beside its repository: removed, not moved.
  mkdirSync(join(dir, "repo", ".git"), { recursive: true });
  mkdirSync(join(dir, "repo-worktrees"));
  refused(join(dir, "repo-worktrees", "branch"), join(dir, "new"), "removed-worktree");
});
