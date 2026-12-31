import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);

async function loadSubject() {
  return jiti.import("./patch.ts");
}

test("pairs real Git changes when either side lacks its final newline", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const root = mkdtempSync(join(tmpdir(), "pi-web-patch-newline-"));
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  try {
    git("init", "--quiet");
    git("config", "core.autocrlf", "false");
    writeFileSync(join(root, "note.txt"), "old");
    git("add", "note.txt");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "initial");
    for (const next of ["new", "new\n"]) {
      writeFileSync(join(root, "note.txt"), next);
      const patch = git("diff", "--no-ext-diff", "--no-color");
      const rows = parseUnifiedPatch(patch)[0].rows;
      const lines = rows.filter((row) => row.type === "line");
      assert.equal(lines.length, 1);
      assert.equal(lines[0].left.text, "old");
      assert.equal(lines[0].right.text, "new");
      assert.equal(rows.filter((row) => row.type === "hunk" && row.text.startsWith("\\ No newline")).length, next.endsWith("\n") ? 1 : 2);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps blank context lines Git writes without their leading space", async () => {
  const { parseUnifiedPatch, unifiedDiffLines } = await loadSubject();
  const root = mkdtempSync(join(tmpdir(), "pi-web-patch-blank-"));
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  try {
    git("init", "--quiet");
    git("config", "core.autocrlf", "false");
    writeFileSync(join(root, "note.txt"), "one\n\nthree\n\nfive\n\n");
    git("add", "note.txt");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "initial");
    writeFileSync(join(root, "note.txt"), "one\n\nthree\n\nFIVE\n\n");
    const diff = (suppress) => git("-c", `diff.suppressBlankEmpty=${suppress}`, "diff", "--no-ext-diff", "--no-color");
    const lines = (patch) => unifiedDiffLines(parseUnifiedPatch(patch)[0]);
    const suppressed = diff(true);
    assert.match(suppressed, /\n\n three\n\n-five\n/);
    assert.deepEqual(lines(suppressed), lines(diff(false)));
    assert.deepEqual(lines(suppressed).map((line) => [line.oldLineNo, line.newLineNo, line.text]), [
      [2, 2, ""],
      [3, 3, "three"],
      [4, 4, ""],
      [5, null, "five"],
      [null, 5, "FIVE"],
      [6, 6, ""],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an empty line outside a hunk is no context line", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/one.ts
+++ b/one.ts
@@ -1 +1 @@
-a
+b

--- a/two.ts
+++ b/two.ts
@@ -1,2 +1,2 @@
 c
-d
+e
`);
  assert.deepEqual(files.map((file) => file.rows.filter((row) => row.type === "line").length), [1, 2]);
  // A patch cut off inside a hunk gains no line from the line break it ends with.
  const cut = parseUnifiedPatch("--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n one\n");
  assert.equal(cut[0].rows.filter((row) => row.type === "line").length, 1);
});

test("parses paired changes into split diff rows", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -10,3 +10,3 @@
 const keep = true;
-const value = "old";
+const value = "new";
 done();
`);

  assert.equal(files?.length, 1);
  assert.equal(files?.[0].oldPath, "demo.ts");
  assert.equal(files?.[0].newPath, "demo.ts");
  assert.deepEqual(files?.[0].rows.filter((row) => row.type === "line"), [
    {
      type: "line",
      left: { lineNo: 10, text: "const keep = true;", type: "context" },
      right: { lineNo: 10, text: "const keep = true;", type: "context" },
    },
    {
      type: "line",
      left: { lineNo: 11, text: 'const value = "old";', type: "removed" },
      right: { lineNo: 11, text: 'const value = "new";', type: "added" },
    },
    {
      type: "line",
      left: { lineNo: 12, text: "done();", type: "context" },
      right: { lineNo: 12, text: "done();", type: "context" },
    },
  ]);
});

test("pads one-sided additions and removes timestamp suffixes from file paths", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts\t2026-01-01
+++ b/demo.ts\t2026-01-02
@@ -1,1 +1,2 @@
 first
+second
`);

  assert.equal(files?.[0].oldPath, "demo.ts");
  assert.equal(files?.[0].newPath, "demo.ts");
  assert.deepEqual(files?.[0].rows.at(-1), {
    type: "line",
    left: { lineNo: null, text: "", type: "empty" },
    right: { lineNo: 2, text: "second", type: "added" },
  });
});

test("treats in-hunk lines that look like file headers as content", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  // The added line's content starts with "++ " and the removed line's with
  // "-- ", so the raw diff lines are "+++ ..." and "--- ...". They must be
  // parsed as one file's added/removed content, not as new file headers.
  const files = parseUnifiedPatch(`--- a/notes.md
+++ b/notes.md
@@ -1,2 +1,2 @@
-- old bullet
++ new bullet
 tail
`);

  assert.equal(files?.length, 1);
  assert.equal(files?.[0].newPath, "notes.md");
  const lines = files?.[0].rows.filter((row) => row.type === "line");
  assert.deepEqual(lines?.[0], {
    type: "line",
    left: { lineNo: 1, text: "- old bullet", type: "removed" },
    right: { lineNo: 1, text: "+ new bullet", type: "added" },
  });
  assert.deepEqual(lines?.[1], {
    type: "line",
    left: { lineNo: 2, text: "tail", type: "context" },
    right: { lineNo: 2, text: "tail", type: "context" },
  });
});

test("parses multiple files, resuming header detection after each hunk", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/one.ts
+++ b/one.ts
@@ -1 +1 @@
-a
+b
--- a/two.ts
+++ b/two.ts
@@ -1 +1 @@
-c
+d
`);

  assert.equal(files?.length, 2);
  assert.equal(files?.[0].newPath, "one.ts");
  assert.equal(files?.[1].newPath, "two.ts");
});

test("drops git's a/ and b/ prefixes only at the start of their own side", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/b/a/x.ts
+++ b/a/b/x.ts
@@ -1 +1 @@
-a
+b
--- src/a/y.ts
+++ src/b/y.ts
@@ -1 +1 @@
-c
+d
`);

  assert.equal(files?.[0].oldPath, "b/a/x.ts");
  assert.equal(files?.[0].newPath, "a/b/x.ts");
  assert.equal(files?.[1].oldPath, "src/a/y.ts");
  assert.equal(files?.[1].newPath, "src/b/y.ts");
});

test("leaves out a /dev/null side instead of naming it as a path", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- /dev/null
+++ b/added.ts
@@ -0,0 +1 @@
+new
--- a/gone.ts\t2026-01-01
+++ /dev/null\t2026-01-02
@@ -1 +0,0 @@
-old
`);

  assert.equal(files?.[0].oldPath, undefined);
  assert.equal(files?.[0].newPath, "added.ts");
  assert.equal(files?.[1].oldPath, "gone.ts");
  assert.equal(files?.[1].newPath, undefined);
});

test("unquotes Git C-escaped non-ASCII and special-character file paths", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const root = mkdtempSync(join(tmpdir(), "pi-web-patch-c-quote-"));
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  try {
    git("init", "--quiet");
    git("config", "core.autocrlf", "false");
    // Valid on POSIX and Windows alike; Git's default core.quotePath C-quotes non-ASCII bytes.
    writeFileSync(join(root, "说明7.md"), "old\n");
    writeFileSync(join(root, "🚀.md"), "launch\n");
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "initial");

    writeFileSync(join(root, "说明7.md"), "new\n");
    rmSync(join(root, "🚀.md"));
    writeFileSync(join(root, "新增.md"), "added\n");
    git("add", "-N", "新增.md");

    // Pinned so a user's core.quotePath=false or diff.noprefix/mnemonicPrefix cannot change the headers.
    const rawPatch = git("-c", "core.quotePath=true", "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false", "diff", "--no-ext-diff", "--no-color");
    assert.match(rawPatch, /--- "a\/\\350\\257\\264\\346\\230\\2167\.md"/);
    const files = parseUnifiedPatch(rawPatch);
    const byPath = new Map(files.map((file) => [file.newPath ?? file.oldPath, file]));
    assert.equal(byPath.get("说明7.md")?.oldPath, "说明7.md");
    assert.equal(byPath.get("说明7.md")?.newPath, "说明7.md");
    assert.equal(byPath.get("🚀.md")?.oldPath, "🚀.md");
    assert.equal(byPath.get("🚀.md")?.newPath, undefined);
    assert.equal(byPath.get("新增.md")?.oldPath, undefined);
    assert.equal(byPath.get("新增.md")?.newPath, "新增.md");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  // Escaped quotes, backslashes, tabs, newlines, trailing spaces, literal UTF-8/emoji in quotes, and timestamps.
  const special = parseUnifiedPatch([
    '--- "a/docs/a\\"b\\\\c\\td\\ne.txt"\t2026-01-01 00:00:00 +0000',
    '+++ "b/docs/a\\"b\\\\c\\td\\ne.txt"\t2026-01-02 00:00:00 +0000',
    "@@ -1 +1 @@",
    "-old",
    "+new",
    '--- "a/docs/说明 🚀 "',
    '+++ "/dev/null"\t2026-01-02',
    "@@ -1 +0,0 @@",
    "-gone",
  ].join("\n"));
  assert.equal(special?.[0].oldPath, 'docs/a"b\\c\td\ne.txt');
  assert.equal(special?.[0].newPath, 'docs/a"b\\c\td\ne.txt');
  assert.equal(special?.[1].oldPath, "docs/说明 🚀 ");
  assert.equal(special?.[1].newPath, undefined);

  // Unterminated quotes fall back without crashing; the remaining C escapes decode too.
  const malformed = parseUnifiedPatch([
    '--- "a/unterminated.ts',
    "+++ b/unterminated.ts",
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "--- /dev/null",
    '+++ "b/docs/\\a\\b\\f\\r\\v.txt"',
    "@@ -0,0 +1 @@",
    "+c",
  ].join("\n"));
  assert.equal(malformed?.[0].oldPath, '"a/unterminated.ts');
  assert.equal(malformed?.[0].newPath, "unterminated.ts");
  assert.equal(malformed?.[1].oldPath, undefined);
  assert.equal(malformed?.[1].newPath, "docs/\x07\b\f\r\v.txt");
});

test("returns null for text without diff lines", async () => {
  const { parseUnifiedPatch } = await loadSubject();

  assert.equal(parseUnifiedPatch("not a patch"), null);
});

test("a file's rows flatten to one column in patch order", async () => {
  const { parseUnifiedPatch, unifiedDiffLines } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -10,3 +10,4 @@
 const keep = true;
-const value = "old";
+const value = "new";
+const extra = 1;
 done();
`);

  assert.deepEqual(unifiedDiffLines(files[0]), [
    { type: "context", text: "const keep = true;", oldLineNo: 10, newLineNo: 10 },
    { type: "removed", text: 'const value = "old";', oldLineNo: 11, newLineNo: null },
    { type: "added", text: 'const value = "new";', oldLineNo: null, newLineNo: 11 },
    { type: "added", text: "const extra = 1;", oldLineNo: null, newLineNo: 12 },
    { type: "context", text: "done();", oldLineNo: 12, newLineNo: 13 },
  ]);
});

test("a single column drops the hunk headers and the padding of a one-sided change", async () => {
  const { parseUnifiedPatch, unifiedDiffLines } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -1,1 +1,2 @@
 first
+second
@@ -40,1 +41,1 @@
-older
+newer
`);

  const lines = unifiedDiffLines(files[0]);
  assert.deepEqual(lines.map((line) => line.type), ["context", "added", "gap", "removed", "added"]);
  // The lines left out between the hunks stay one gap row, as in the split view.
  assert.deepEqual(lines[2], { type: "gap", count: 38 });
  const textLines = lines.filter((line) => line.type !== "gap");
  assert.deepEqual(textLines.map((line) => line.text), ["first", "second", "older", "newer"]);
  // No padded empty row sits where the split view leaves a blank half-row.
  assert.equal(textLines.filter((line) => line.text === "").length, 0);
});

test("marks the unchanged lines left out between hunks, from their headers", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -3,3 +3,3 @@
 a
-b
+B
 c
@@ -20,3 +20,4 @@
 x
+y
 z
 w
@@ -23,2 +24,2 @@
-p
+P
 q
--- a/two.ts
+++ b/two.ts
@@ -50,1 +50,1 @@
-m
+M
`);

  const kinds = (file) => file.rows
    .filter((row) => row.type !== "hunk")
    .map((row) => (row.type === "gap" ? `gap ${row.count}` : "line"));
  // None before the first hunk (lines 1-2 are not shown either), none between
  // the contiguous second and third hunks, none carried into the next file.
  assert.deepEqual(kinds(files[0]), ["line", "line", "line", "gap 14", "line", "line", "line", "line", "line", "line"]);
  assert.deepEqual(kinds(files[1]), ["line"]);
});

test("counts gaps around hunks with an empty side", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  // --unified=0: "-5,0 +6,2" inserts after old line 5, "-9,2 +10,0" deletes
  // after new line 10.
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -2 +2 @@
-a
+A
@@ -5,0 +6,2 @@
+n1
+n2
@@ -9,2 +10,0 @@
-d1
-d2
@@ -13 +13 @@
-e
+E
`);

  assert.deepEqual(files[0].rows.filter((row) => row.type === "gap"), [
    { type: "gap", count: 3 },
    { type: "gap", count: 3 },
    { type: "gap", count: 2 },
  ]);
});

test("labels a gap's count in the UI language", async () => {
  const { diffGapLabel } = await loadSubject();
  const t = (key, params) => `${key}${params ? JSON.stringify(params) : ""}`;

  assert.equal(diffGapLabel(1, t), "diff.unchangedLine");
  assert.equal(diffGapLabel(7, t), 'diff.unchangedLines{"count":7}');
});

test("a patch without @@ headers gets no made-up line numbers", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch("--- a/x.ts\n+++ b/x.ts\n-old\n+new\n");
  const lines = files?.[0].rows.filter((row) => row.type === "line");
  assert.deepEqual(lines?.map((row) => [row.left.lineNo, row.right.lineNo]), [[null, null]]);
  assert.equal(parseUnifiedPatch("--- a/x.ts\n+++ b/x.ts\n@@ -3 +3 @@\n-old\n+new\n")?.[0].rows.at(-1).left.lineNo, 3);
});

test("a file created or deleted whole is one-sided, an edit is not", async () => {
  const { isOneSidedPatch } = await loadSubject();
  const root = mkdtempSync(join(tmpdir(), "pi-web-patch-one-side-"));
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const diff = (...args) => git("diff", "--no-ext-diff", "--no-color", ...args);
  try {
    git("init", "--quiet");
    git("config", "core.autocrlf", "false");
    writeFileSync(join(root, "kept.txt"), "one\ntwo\n");
    writeFileSync(join(root, "gone.txt"), "a\nb\n");
    writeFileSync(join(root, "blob.bin"), Buffer.from([0, 1, 2]));
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "initial");

    writeFileSync(join(root, "new.txt"), "x\ny\n");
    git("add", "-N", "new.txt");
    assert.equal(isOneSidedPatch(diff("--", "new.txt")), true);
    rmSync(join(root, "gone.txt"));
    assert.equal(isOneSidedPatch(diff("--", "gone.txt")), true);

    // Lines only added to a file that had some: its context sits on both sides.
    writeFileSync(join(root, "kept.txt"), "one\ntwo\nthree\n");
    assert.equal(isOneSidedPatch(diff("--", "kept.txt")), false);
    writeFileSync(join(root, "kept.txt"), "uno\ndos\n");
    assert.equal(isOneSidedPatch(diff("--", "kept.txt")), false);

    // No lines at all: nothing to put in one column or two.
    writeFileSync(join(root, "blob.bin"), Buffer.from([0, 9, 9]));
    assert.equal(isOneSidedPatch(diff("--", "blob.bin")), false);
    writeFileSync(join(root, "new-empty.txt"), "");
    git("add", "-N", "new-empty.txt");
    assert.equal(isOneSidedPatch(diff("--", "new-empty.txt")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("marks changed words only where one removed line is followed by one added line, as pi's TUI does", async () => {
  const { markChangedWords, parseUnifiedPatch, unifiedDiffLines } = await loadSubject();
  const patch = [
    "--- a/app.ts",
    "+++ b/app.ts",
    "@@ -1,6 +1,6 @@",
    " keep",
    '-const label = "old";',
    '+const label = "new";',
    " keep",
    "-let first = 1;",
    "-let second = 2;",
    "+let first = 10;",
    "+let second = 20;",
  ].join("\n");
  const [file] = parseUnifiedPatch(patch);
  const rows = markChangedWords(file.rows).filter((row) => row.type === "line");
  const marks = (cell) => cell.changed?.map(([start, end]) => cell.text.slice(start, end));
  assert.deepEqual(rows.map((row) => [marks(row.left), marks(row.right)]), [
    [undefined, undefined],
    [["old"], ["new"]],
    [undefined, undefined],
    // Two lines for two: which old line each new one replaced is a guess, so neither is marked.
    [undefined, undefined],
    [undefined, undefined],
  ]);
  // The parsed rows stay as they were: a folded card never computes the marks.
  assert.equal(file.rows.some((row) => row.type === "line" && row.left.changed), false);

  // The one-column view reads the same marks off the pair.
  const lines = unifiedDiffLines({ ...file, rows: markChangedWords(file.rows) });
  assert.deepEqual(lines.filter((line) => line.changed).map((line) => [line.type, marks(line)]), [
    ["removed", ["old"]],
    ["added", ["new"]],
  ]);
});
