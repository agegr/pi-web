import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./file-fuzzy.ts");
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
});

test("recognizes a token naming a path outside the project index", async () => {
  const { isOutsideCwdPathQuery } = await loadSubject();

  for (const query of ["/", "/etc/ng", "~", "~/Dev/", "./src", ".", "..", "../lib", "src/../lib", "\\\\host\\share", "C:\\Users", "C:/Users"]) {
    assert.equal(isOutsideCwdPathQuery(query), true, query);
  }
  for (const query of ["", "src", "src/comp", "chat.tsx", "..foo", "a/.hidden", "~someone", "C:"]) {
    assert.equal(isOutsideCwdPathQuery(query), false, query);
  }
});
