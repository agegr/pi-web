import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  FOLDER_PRESENCE_CHECK_MS,
  FOLDER_STAT_TIMEOUT_MS,
  checkFolderPresence,
  folderPresence,
  isFolderMissing,
  recordFolderPresence,
  resetFolderPresenceForTests,
  setFolderCheckForTests,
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

test("a folder whose stat hangs counts as there after the time limit, and its stat is not repeated", async (t) => {
  fixture(t);
  const calls = [];
  let answer;
  setFolderCheckForTests((folder) => {
    calls.push(folder);
    if (folder !== "/hung") return Promise.resolve(folder === "/gone");
    return new Promise((resolve) => { answer = resolve; });
  });
  const started = Date.now();
  const first = await folderPresence(["/hung", "/gone", "/here"], 50);
  assert.ok(Date.now() - started < 1_000, "the list does not wait for the hung folder");
  assert.deepEqual([...first], [["/hung", false], ["/gone", true], ["/here", false]]);

  await folderPresence(["/hung"], 20);
  assert.deepEqual(calls.filter((folder) => folder === "/hung"), ["/hung"], "the hung stat is joined, not started again");

  // Once it answers, the next call asks afresh.
  answer(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...await folderPresence(["/hung"], 50)], [["/hung", false]], "a fresh stat");
  assert.equal(calls.filter((folder) => folder === "/hung").length, 2);
});

test("the running poll's check finishes within the time limit while a folder hangs", async (t) => {
  const f = fixture(t);
  setFolderCheckForTests((folder) => folder === "/hung" ? new Promise(() => {}) : Promise.resolve(false));
  recordFolderPresence(new Map([["/hung", false], ["/here", false]]));
  const run = f.start(3_000_000);
  assert.ok(run);
  const started = Date.now();
  await run;
  assert.ok(Date.now() - started < FOLDER_STAT_TIMEOUT_MS + 500, "the check ends at the time limit");
  assert.equal(f.changes, 0, "a folder that cannot be checked is not reported as gone");
  const next = f.start(3_000_000 + FOLDER_PRESENCE_CHECK_MS);
  assert.ok(next, "the next check can start");
  await next;
});

test("a stat that answered while the event loop was busy wins over the time limit", async (t) => {
  const { root } = fixture(t);
  const gone = join(root, "gone");
  const pending = folderPresence([gone, root], 20);
  // Busy past the time limit: the stats finish meanwhile on libuv's pool, and
  // the timer and their answers are both due when the loop gets back.
  const until = Date.now() + 200;
  while (Date.now() < until) { /* block */ }
  assert.deepEqual([...await pending], [[gone, true], [root, false]]);
});
