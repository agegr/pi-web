import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  endFileDraft,
  getFileDraft,
  getFileDraftRevision,
  isFileDraftDirty,
  markFileDraftConflict,
  rebaseFileDraft,
  setFileDraftText,
  startFileDraft,
} = await jiti.import("./file-drafts.ts");

const PATH = "/project/config.yaml";

function start(text = "a: 1\n", base = "0".repeat(64)) {
  startFileDraft(PATH, { text, base, returnMode: "source" });
  return getFileDraft(PATH).revision;
}

test("typing and a rebase keep the draft's revision; a new draft gets another", () => {
  const revision = start();
  setFileDraftText(PATH, "a: 2\n");
  assert.equal(getFileDraft(PATH).revision, revision);
  assert.ok(isFileDraftDirty(getFileDraft(PATH)));
  rebaseFileDraft(PATH, revision, "a: 2\n", "1".repeat(64));
  assert.equal(getFileDraft(PATH).revision, revision);
  assert.equal(getFileDraft(PATH).base, "1".repeat(64));
  assert.equal(isFileDraftDirty(getFileDraft(PATH)), false);
  assert.notEqual(start(), revision);
  endFileDraft(PATH);
});

test("a save's answer never reaches a draft started after it", () => {
  // A save left from the first draft; the user cancelled and edited again.
  const old = start("a: 1\n", "0".repeat(64));
  endFileDraft(PATH);
  const current = start("a: 1\n", "2".repeat(64));
  setFileDraftText(PATH, "a: 3\n");

  assert.equal(getFileDraftRevision(PATH, old), undefined);
  rebaseFileDraft(PATH, old, "a: 9\n", "9".repeat(64));
  markFileDraftConflict(PATH, old);
  const draft = getFileDraft(PATH);
  assert.equal(draft.revision, current);
  assert.equal(draft.base, "2".repeat(64));
  assert.equal(draft.original, "a: 1\n");
  assert.equal(draft.conflict, false);

  markFileDraftConflict(PATH, current);
  assert.equal(getFileDraft(PATH).conflict, true);
  endFileDraft(PATH);
});
