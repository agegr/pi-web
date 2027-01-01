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

  assert.equal(buildAtMentionText("notes/todo.md", false), "notes/todo.md ");
  assert.equal(buildAtMentionText("project files/design brief.md", false), "\"project files/design brief.md\" ");
  assert.equal(
    buildAtMentionsText([
      { path: "notes/todo.md", isDir: false },
      { path: "project files/design brief.md", isDir: false },
      { path: "data", isDir: true },
    ]),
    "notes/todo.md \"project files/design brief.md\" data/ ",
  );
});

test("builds line-scoped file mentions", async () => {
  const { buildFileLineMentionText } = await loadSubject();

  assert.equal(buildFileLineMentionText("src/app.ts", 12, 12), "src/app.ts:12 ");
  assert.equal(buildFileLineMentionText("src/app.ts", 18, 12), "src/app.ts:12-18 ");
  assert.equal(
    buildFileLineMentionText("project files/app.ts", 3, 9),
    "\"project files/app.ts\":3-9 ",
  );
  assert.equal(buildFileLineMentionText("src/app.ts", 0, 0), "src/app.ts:1 ");
});

test("path queries rank prefixes first and keep the letters-in-order fallback", async () => {
  const { buildEntriesFromFiles, filterFileEntries } = await loadSubject();
  const entries = buildEntriesFromFiles([
    "app/api/files/[...path]/route.ts",
    "src/app.ts",
    "src/deep/file.ts",
  ]);

  assert.deepEqual(
    filterFileEntries(entries, "src/").map((entry) => entry.path),
    ["src/deep", "src/app.ts", "src/deep/file.ts"],
  );
  // A query skipping a segment or abbreviating one still finds the file by
  // its letters in order, as it did before path listings ("../" tokens list a
  // directory instead and never reach the index). A substring ranks above it.
  assert.deepEqual(filterFileEntries(entries, "api/files/route").map((entry) => entry.path), ["app/api/files/[...path]/route.ts"]);
  assert.deepEqual(filterFileEntries(entries, "src/dfile").map((entry) => entry.path), ["src/deep/file.ts"]);
  assert.deepEqual(filterFileEntries(entries, "files/[...path]/rou").map((entry) => entry.path), ["app/api/files/[...path]/route.ts"]);
  assert.deepEqual(filterFileEntries(entries, "sdt").map((entry) => entry.path), ["src/deep/file.ts"]);
});

test("a backslash in an index query separates folders, as on Windows", async () => {
  const { buildEntriesFromFiles, filterFileEntries } = await loadSubject();
  const entries = buildEntriesFromFiles(["components/ChatInput.tsx", "components/ui/Menu.tsx", "lib/chat.ts"]);
  const paths = (query) => filterFileEntries(entries, query).map((entry) => entry.path);
  for (const [typed, same] of [["components\\", "components/"], ["components\\Chat", "components/Chat"], ["components\\ui\\M", "components/ui/M"]]) {
    assert.ok(paths(typed).length > 0, typed);
    assert.deepEqual(paths(typed), paths(same), typed);
  }
});

test("a fuzzy file match cannot assemble one character from two different emoji", async () => {
  const { buildEntriesFromFiles, filterFileEntries, filterPathEntries } = await loadSubject();
  // The first emoji shares the rocket's high surrogate, the second its low one.
  const entries = buildEntriesFromFiles(["😁🪀.txt", "🚀.txt"]);
  assert.deepEqual(filterFileEntries(entries, "🚀").map((entry) => entry.path), ["🚀.txt"]);
  const listing = entries.map(({ path }) => ({ path: `./${path}`, isDir: false }));
  assert.deepEqual(filterPathEntries(listing, "./", "🚀t").map((entry) => entry.path), ["./🚀.txt"]);
});

test("ranks an index exactly as scoring and sorting every match does", async () => {
  const { buildEntriesFromFiles, filterFileEntries } = await loadSubject();
  let seed = 9;
  const next = (count) => (seed = (seed * 48271) % 2147483647) % count;
  const names = ["src", "lib", "Src", "app", "\u00e9cole", "e", "file-2.ts", "file-10.ts", "File-2.ts", "a_b", "a-b", "index.ts", "README.md", "\u4e2d\u6587.md", ".env"];
  const files = [...new Set(Array.from({ length: 3_000 }, () => Array.from({ length: 1 + next(5) }, () => names[next(names.length)]).join("/")))];
  const depth = (path) => path.split("/").length;
  const byPath = (a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path);

  const entries = buildEntriesFromFiles(files);
  assert.deepEqual(entries, [...entries].sort(byPath));
  assert.equal(entries.filter((entry) => !entry.isDir).length, files.length);

  for (const query of ["s", "src", "SRC/", "src/lib", "file-", "fl2", "ts", "e", "\u00e9", "\u4e2d", "index.ts", "src/idx", "zzz", "a/b"]) {
    const lower = query.toLowerCase();
    const letters = (text) => { let at = 0; for (const unit of text) if (unit === lower[at]) at += 1; return at === lower.length; };
    const score = ({ path, isDir }) => {
      const whole = path.toLowerCase();
      const name = lower.includes("/") ? whole : whole.slice(whole.lastIndexOf("/") + 1);
      const rung = name === lower ? 100 : name.startsWith(lower) ? 80 : name.includes(lower) ? 50
        : whole.includes(lower) ? 30 : letters(whole) ? 10 : 0;
      return rung && isDir ? rung + 10 : rung;
    };
    const ranked = entries.filter(score).sort((a, b) => score(b) - score(a) || byPath(a, b));
    for (const limit of [1, 20, 500]) assert.deepEqual(filterFileEntries(entries, query, limit), ranked.slice(0, limit), `${query} ${limit}`);
  }
  assert.deepEqual(filterFileEntries(entries, ""), entries.slice(0, 20));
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
  const { buildAtInsertText, extractAtQuery, nextAtQuery } = await loadSubject();
  // What the composer does with a folder row picked for the @ token ending `draft`.
  const pick = (draft, path) => {
    const token = extractAtQuery(draft);
    const { text, cursorOffset } = buildAtInsertText(path, true, token.quoted);
    const before = draft.slice(0, token.start);
    const caret = before.length + cursorOffset;
    const value = before + text;
    return { value, caret, query: nextAtQuery({ ...token, folder: { before, inserted: text.slice(0, cursorOffset) } }, value, caret) };
  };

  const dir = pick("see @../sh", "../shared");
  assert.equal(dir.value, "see ../shared/");
  // The inserted token still names a path, so the menu lists the new directory.
  assert.equal(dir.query.start, 4);
  assert.equal(dir.query.query, "../shared/");
  assert.equal(isOutsideCwdPathQuery(dir.query.query), true);
  // Typing on narrows it; a space, an edit of the folder or of the text before it ends it.
  const typed = nextAtQuery(dir.query, "see ../shared/ap", 16);
  assert.equal(typed.query, "../shared/ap");
  assert.equal(nextAtQuery(typed, "see ../shared/ap ", 17), null);
  assert.equal(nextAtQuery(typed, "see ../shared", 13), null);
  assert.equal(nextAtQuery(typed, "sea ../shared/ap", 16), null);
  // Without a picked folder the same text is no token, and a new @ opens the menu again.
  assert.equal(nextAtQuery(null, "see ../shared/", 14), null);
  assert.equal(nextAtQuery(typed, "see ../shared/ @li", 18).query, "li");

  // A listed file closes the mention the way an index entry does.
  assert.deepEqual(buildAtInsertText("../shared/app.ts", false), {
    text: "../shared/app.ts ",
    cursorOffset: 17,
  });

  // A backspace over the space after a file continues its token; a second one ends it.
  const file = { start: 4, query: "", quoted: false, folder: { before: "see ", inserted: "src/app.ts" } };
  assert.equal(nextAtQuery(file, "see src/app.ts", 14).query, "src/app.ts");
  assert.equal(nextAtQuery(file, "see src/app.t", 13), null);
  assert.equal(nextAtQuery(file, "see src/app.ts x", 16), null);

  // Spaces keep the quoted form; the caret sits before the closing quote so
  // typing and the next completion stay inside the quoted token.
  const quotedDir = pick("@~/My", "~/My Docs");
  assert.equal(quotedDir.value, '"~/My Docs/"');
  assert.equal(quotedDir.caret, 11);
  assert.equal(quotedDir.query.query, "~/My Docs/");
  assert.equal(quotedDir.query.quoted, true);
  assert.equal(isOutsideCwdPathQuery(quotedDir.query.query), true);
  assert.equal(nextAtQuery(quotedDir.query, quotedDir.value, 12), null);
  assert.equal(buildAtInsertText("~/My Docs/read me.md", false).text, '"~/My Docs/read me.md" ');
});

test("a separator is what pi-tui's is, for every character", async () => {
  // The copy exists because pi-tui's utils.js cannot load in Safari 16.2; an upgrade that changes the rule fails here.
  const { AUTOCOMPLETE_SEPARATOR } = await loadSubject();
  const { autocompleteSeparatorRegex } = await import("@earendil-works/pi-tui/dist/utils.js");
  const differ = [];
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const character = String.fromCodePoint(code);
    if (AUTOCOMPLETE_SEPARATOR.test(character) !== autocompleteSeparatorRegex.test(character)) differ.push(code.toString(16));
  }
  assert.deepEqual(differ, []);
});

test("the @ menu opens where pi's editor opens its file menu, with the same token", async () => {
  const { extractAtQuery } = await loadSubject();
  const { Editor, CombinedAutocompleteProvider } = await import("@earendil-works/pi-tui");
  const editor = new Editor({ requestRender() {} }, { borderColor: (text) => text, selectList: {} });
  const provider = new CombinedAutocompleteProvider([], "/");
  const piToken = (line) => {
    editor.setText(line);
    return editor.isInTriggerContext() ? provider.extractAtPrefix(line) : null;
  };
  const drafts = [
    "@", "@src", "see @src", "看一下：@src", "看一下，@", "好的。@lib/a", "（@src", "「@src", "(@lib", "[@lib", "{@x", "<@x", "`@src/ma", "((@x",
    "(@x)", "app/[slug]/@x", "foo@bar", "看@src", "npm @scope/pkg", "node_modules/@scope/pkg", "a.(@x", "=@x", "'@x", "\"@x",
    "@src/app.ts，然后", "@src/app.ts 然后", "@a=b", "@it's", "@\"my dir/fi", "say @\"my dir/fi", "（@\"my dir", "x@\"my dir",
    "\"a\" @\"b c", "@\"a\" b", "@src\t", "@src　x", "line one\n(@two", "@one\nfoo@two", "emoji 🙂@x", "🙂 @x",
  ];
  for (const draft of drafts) {
    const line = draft.slice(draft.lastIndexOf("\n") + 1);
    const pi = piToken(line);
    const ours = extractAtQuery(draft);
    assert.equal(ours && draft.slice(ours.start), pi, draft);
    if (ours) assert.equal(ours.query, pi.slice(ours.quoted ? 2 : 1), draft);
  }
  assert.deepEqual(extractAtQuery("看一下：@src"), { start: 4, query: "src", quoted: false });
  assert.deepEqual(extractAtQuery("(@lib"), { start: 1, query: "lib", quoted: false });
  assert.equal(extractAtQuery("@src/app.ts，然后"), null);
  assert.equal(extractAtQuery("mail foo@bar.com"), null);
});

test("a picked row replaces only the token, and a path with CJK punctuation is quoted", async () => {
  const { buildAtInsertText, extractAtQuery, nextAtQuery } = await loadSubject();
  const draft = "看一下：(@sr";
  const token = extractAtQuery(draft);
  const insert = buildAtInsertText("src/app.ts", false, token.quoted);
  assert.equal(draft.slice(0, token.start) + insert.text, "看一下：(src/app.ts ");
  // A token ends at CJK punctuation, so a path holding one is quoted, as pi-tui writes it.
  assert.equal(buildAtInsertText("docs/草稿，旧.md", false).text, '"docs/草稿，旧.md" ');
  // Inside a picked folder the token ends at the same separators.
  const folder = { start: 4, query: "", quoted: false, folder: { before: "看一下：", inserted: "src/" } };
  assert.equal(nextAtQuery(folder, "看一下：src/ap", 10).query, "src/ap");
  assert.equal(nextAtQuery(folder, "看一下：src/ap，", 11), null);
  const quoted = { start: 1, query: "", quoted: true, folder: { before: "(", inserted: '"my dir/' } };
  assert.deepEqual(nextAtQuery(quoted, '("my dir/a，b', 12), { start: 1, query: "my dir/a，b", quoted: true, folder: quoted.folder });
});

test("a path that starts the prompt never reads as a command", async () => {
  const { buildAtInsertText, buildAtMentionText, buildFileLineMentionText } = await loadSubject();
  assert.equal(buildAtMentionText("!date", false), "./!date ");
  assert.equal(buildAtInsertText("/export", false).text, '"/export" ');
  assert.equal(buildFileLineMentionText("/export", 2, 2), '"/export":2 ');
  assert.equal(buildAtMentionText("/etc/hosts", false), "/etc/hosts ");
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
