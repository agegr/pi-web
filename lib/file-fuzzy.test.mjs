import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { isOutsideCwdPathQuery } = await jiti.import("./at-path.ts");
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
  // prefix of nor a substring in "app/api/files/[...path]/route.ts", and path
  // queries get no subsequence fallback, so a typed ".." cannot scatter
  // across unrelated paths. A substring of the path still matches.
  assert.deepEqual(filterFileEntries(entries, "api/files/route"), []);
  assert.deepEqual(filterFileEntries(entries, "files/[...path]/rou").map((entry) => entry.path), ["app/api/files/[...path]/route.ts"]);
  // A name without a slash keeps the subsequence fallback.
  assert.deepEqual(filterFileEntries(entries, "sdt").map((entry) => entry.path), ["src/deep/file.ts"]);
});

test("a listing matches a name by prefix, substring or letters in order, folders first", async () => {
  const { filterPathEntries } = await loadSubject();
  const entries = [
    { path: "./ChatInput.tsx", isDir: false },
    { path: "./nested.txt", isDir: false },
    { path: "./nested", isDir: true },
  ];

  assert.deepEqual(filterPathEntries(entries, "./", "nest").map((entry) => entry.path), [
    "./nested",
    "./nested.txt",
  ]);
  assert.deepEqual(filterPathEntries(entries, "./", "put").map((entry) => entry.path), ["./ChatInput.tsx"]);
  assert.deepEqual(filterPathEntries(entries, "./", "chinput").map((entry) => entry.path), ["./ChatInput.tsx"]);
  assert.deepEqual(filterPathEntries(entries, "./", "zzz"), []);
  // An empty segment lists the directory: folders first, then alphabetically.
  assert.deepEqual(filterPathEntries(entries, "./", "").map((entry) => entry.path), [
    "./nested",
    "./ChatInput.tsx",
    "./nested.txt",
  ]);
});

test("a listed directory is inserted under its typed prefix and leaves the menu open", async () => {
  const { buildAtInsertText, extractAtQuery } = await loadSubject();

  const dir = buildAtInsertText("../shared", true);
  assert.deepEqual(dir, { text: "@../shared/", cursorOffset: 11 });
  // The inserted token still names a path, so the menu lists the new directory.
  const next = extractAtQuery(dir.text);
  assert.equal(next?.query, "../shared/");
  assert.equal(isOutsideCwdPathQuery(next.query), true);

  // A listed file closes the mention the way an index entry does.
  assert.deepEqual(buildAtInsertText("../shared/app.ts", false), {
    text: "@../shared/app.ts ",
    cursorOffset: 18,
  });

  // Spaces keep the existing quoted form; the caret sits before the closing
  // quote so typing and the next completion stay inside the quoted token.
  const quotedDir = buildAtInsertText("~/My Docs", true);
  assert.deepEqual(quotedDir, { text: '@"~/My Docs/"', cursorOffset: 12 });
  const quotedNext = extractAtQuery(quotedDir.text.slice(0, quotedDir.cursorOffset));
  assert.equal(quotedNext?.query, "~/My Docs/");
  assert.equal(isOutsideCwdPathQuery(quotedNext.query), true);
  assert.equal(buildAtInsertText("~/My Docs/read me.md", false).text, '@"~/My Docs/read me.md" ');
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
  // Matches the way the server does: substring and letters in order too.
  assert.deepEqual(narrowPathListing("../bling", last), [{ path: "../sibling", isDir: true }]);
  assert.deepEqual(narrowPathListing("../sbli", last), [{ path: "../sibling", isDir: true }]);
  // Case-insensitive, as the server matches.
  assert.deepEqual(narrowPathListing("../SIB.MD", last), [{ path: "../sib.md", isDir: false }]);
  // Nothing matches, another directory, no earlier listing: nothing to show.
  assert.deepEqual(narrowPathListing("../zzz", last), []);
  assert.deepEqual(narrowPathListing("../sibling/su", last), []);
  assert.deepEqual(narrowPathListing("../sibling/su", null), []);
});
