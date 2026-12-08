import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
async function loadSubject() {
  return jiti.import("./file-fuzzy.ts");
}

test("builds closed file mentions and quotes paths containing spaces", async () => {
  const { buildAtMentionText, buildAtMentionsText } = await loadSubject();

  assert.equal(buildAtMentionText("notes/todo.md", false), "@notes/todo.md ");
  assert.equal(buildAtMentionText("project files/design brief.md", false), "@\"project files/design brief.md\" ");
  assert.equal(
    buildAtMentionsText([
      { path: "notes/todo.md", isDir: false },
      { path: "project files/design brief.md", isDir: false },
      { path: "data", isDir: true },
    ]),
    "@notes/todo.md @\"project files/design brief.md\" @data/ ",
  );
});

test("builds line-scoped file mentions", async () => {
  const { buildFileLineMentionText } = await loadSubject();

  assert.equal(buildFileLineMentionText("src/app.ts", 12, 12), "@src/app.ts:12 ");
  assert.equal(buildFileLineMentionText("src/app.ts", 18, 12), "@src/app.ts:12-18 ");
  assert.equal(
    buildFileLineMentionText("project files/app.ts", 3, 9),
    "@\"project files/app.ts\":3-9 ",
  );
  assert.equal(buildFileLineMentionText("src/app.ts", 0, 0), "@src/app.ts:1 ");
});

test("path queries match path prefixes, not letters scattered across paths", async () => {
  const { buildEntriesFromFiles, filterFileEntries } = await loadSubject();
  const entries = buildEntriesFromFiles([
    "app/api/files/[...path]/route.ts",
    "src/app.ts",
    "src/deep/file.ts",
  ]);

  assert.deepEqual(filterFileEntries(entries, "../"), []);
  assert.deepEqual(
    filterFileEntries(entries, "src/").map((entry) => entry.path),
    ["src/deep", "src/app.ts", "src/deep/file.ts"],
  );
  // A query skipping a segment finds nothing: "api/files/route" is neither a
  // prefix of nor a substring in "app/api/files/[...path]/route.ts", and its
  // letters in order across that path do not count (the TUI, which lists the
  // named directory and matches names by prefix, does not find it either).
  // A substring of the path, from any segment on, still does.
  assert.deepEqual(filterFileEntries(entries, "api/files/route"), []);
  assert.deepEqual(filterFileEntries(entries, "files/[...path]/rou").map((entry) => entry.path), ["app/api/files/[...path]/route.ts"]);
  // A name without a slash keeps the subsequence fallback.
  assert.deepEqual(filterFileEntries(entries, "sdt").map((entry) => entry.path), ["src/deep/file.ts"]);
});

test("a listing shown while the next loads narrows by the segment begun, within the same directory only", async () => {
  const { narrowPathListing } = await loadSubject();
  const last = {
    query: "../sib",
    data: {
      entries: [
        { path: "../sibling", isDir: true },
        { path: "../sib.md", isDir: false },
      ],
      truncated: false,
    },
  };

  assert.deepEqual(narrowPathListing("../sibl", last), [{ path: "../sibling", isDir: true }]);
  assert.deepEqual(narrowPathListing("../sib.md", last), [{ path: "../sib.md", isDir: false }]);
  // Case-insensitive, as the server matches.
  assert.deepEqual(narrowPathListing("../SIB.MD", last), [{ path: "../sib.md", isDir: false }]);
  // Nothing matches, another directory, no earlier listing: nothing to show.
  assert.deepEqual(narrowPathListing("../zzz", last), []);
  assert.deepEqual(narrowPathListing("../sibling/su", last), []);
  assert.deepEqual(narrowPathListing("../sibling/su", null), []);
});
