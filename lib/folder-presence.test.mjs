import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  FOLDER_PRESENCE_CHECK_MS,
  checkFolderPresence,
  folderPresence,
  isFolderMissing,
  recordFolderPresence,
  resetFolderPresenceForTests,
} = await jiti.import("./folder-presence.ts");

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), "pi-web-folder-presence-"));
  resetFolderPresenceForTests();
  t.after(() => {
    resetFolderPresenceForTests();
    fs.rmSync(root, { recursive: true, force: true });
  });
  let changes = 0;
  let now = 1_000_000;
  return {
    root,
    get changes() { return changes; },
    async check() {
      now += FOLDER_PRESENCE_CHECK_MS;
      const run = checkFolderPresence(() => changes++, now);
      assert.ok(run, "a check should start");
      await run;
    },
    start(at) { return checkFolderPresence(() => changes++, at); },
  };
}

test("a folder is missing only when nothing, or something other than a folder, is there", async (t) => {
  const { root } = fixture(t);
  const file = join(root, "file.txt");
  fs.writeFileSync(file, "x");
  assert.equal(await isFolderMissing(root), false);
  assert.equal(await isFolderMissing(join(root, "nothing")), true, "ENOENT");
  assert.equal(await isFolderMissing(join(file, "under-a-file")), true, "ENOTDIR");
  assert.equal(await isFolderMissing(file), true, "a file is no folder");
});

test("a folder that cannot be checked counts as there", { skip: process.getuid?.() === 0 || process.platform === "win32" }, async (t) => {
  const { root } = fixture(t);
  const locked = join(root, "locked");
  fs.mkdirSync(join(locked, "inside"), { recursive: true });
  fs.chmodSync(locked, 0o000);
  try {
    assert.equal(await isFolderMissing(join(locked, "inside")), false, "EACCES answers nothing");
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test("each distinct folder is checked once", async (t) => {
  const { root } = fixture(t);
  const presence = await folderPresence([root, root, "", join(root, "gone")]);
  assert.deepEqual([...presence], [[root, false], [join(root, "gone"), true]]);
});

test("no check runs before a list has recorded its folders", (t) => {
  const f = fixture(t);
  assert.equal(f.start(1_000_000), undefined);
  recordFolderPresence(new Map());
  assert.equal(f.start(1_000_000), undefined, "nor for a list with no folders");
});

test("a folder that goes or comes back reports one change each", async (t) => {
  const f = fixture(t);
  const folder = join(f.root, "project");
  fs.mkdirSync(folder);
  recordFolderPresence(await folderPresence([f.root, folder]));

  await f.check();
  assert.equal(f.changes, 0);

  fs.rmSync(folder, { recursive: true });
  await f.check();
  assert.equal(f.changes, 1);
  await f.check();
  assert.equal(f.changes, 1, "reported once, not on every poll until the list reloads");

  fs.mkdirSync(folder);
  await f.check();
  assert.equal(f.changes, 2);
});

test("checks are throttled and never run in parallel", async (t) => {
  const f = fixture(t);
  recordFolderPresence(await folderPresence([f.root]));
  const first = f.start(5_000_000);
  assert.ok(first);
  assert.equal(f.start(9_000_000), undefined, "a second check waits for the first");
  await first;
  assert.equal(f.start(5_000_000 + FOLDER_PRESENCE_CHECK_MS - 1), undefined, "at most one check per interval");
  const next = f.start(5_000_000 + FOLDER_PRESENCE_CHECK_MS);
  assert.ok(next);
  await next;
});

test("a list recorded while a check runs wins over that check", async (t) => {
  const f = fixture(t);
  const folder = join(f.root, "project");
  fs.mkdirSync(folder);
  recordFolderPresence(await folderPresence([folder]));
  fs.rmSync(folder, { recursive: true });
  const reloaded = await folderPresence([folder]);
  const run = f.start(2_000_000);
  // The list reloads while the check reads, and already marks the folder.
  recordFolderPresence(reloaded);
  await run;
  assert.equal(f.changes, 0, "the newer list is the baseline");
  await f.start(2_000_000 + FOLDER_PRESENCE_CHECK_MS);
  assert.equal(f.changes, 0);
});
