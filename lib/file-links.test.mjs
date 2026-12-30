import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./file-links.ts");
}

test("opens local files for plain, Command, and Ctrl left clicks", async () => {
  const { shouldOpenLocalFileInApp } = await loadSubject();
  const click = {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  };

  assert.equal(shouldOpenLocalFileInApp(click), true);
  assert.equal(shouldOpenLocalFileInApp({ ...click, metaKey: true }), true);
  assert.equal(shouldOpenLocalFileInApp({ ...click, ctrlKey: true }), true);
});

test("leaves secondary modified and non-left clicks to the browser", async () => {
  const { shouldOpenLocalFileInApp } = await loadSubject();
  const click = {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  };

  assert.equal(shouldOpenLocalFileInApp({ ...click, shiftKey: true }), false);
  assert.equal(shouldOpenLocalFileInApp({ ...click, altKey: true }), false);
  assert.equal(shouldOpenLocalFileInApp({ ...click, button: 1 }), false);
  assert.equal(shouldOpenLocalFileInApp({ ...click, defaultPrevented: true }), false);
});

test("resolves absolute markdown file links and strips line suffixes", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref(
      "/home/me/project/components/MarkdownBody.tsx:36",
      "/home/me/project",
    ),
    "/home/me/project/components/MarkdownBody.tsx",
  );
});

test("resolves absolute file links outside cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref(
      "/home/me/.codex/config.toml:12",
      "/home/me/project",
    ),
    "/home/me/.codex/config.toml",
  );
});

test("resolves a bare file name with a line suffix, which reads as a URL scheme", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  for (const href of ["README.md:10", "AppShell.tsx:42:7", "app.ts:10-20", "app.ts:42#L42"]) {
    const name = href.slice(0, href.indexOf(":"));
    assert.equal(resolveLocalFileHref(href, "/home/me/project"), `/home/me/project/${name}`, href);
    assert.equal(resolveLocalFileHref(href, "C:/work/project"), `C:/work/project/${name}`, href);
  }
  // Real schemes stay links: no extension before the colon, or more than numbers after it.
  for (const href of ["mailto:me@example.com", "localhost:3000", "vscode:extension/x", "example.app:open", "web.app:42/path"]) {
    assert.equal(resolveLocalFileHref(href, "/home/me/project"), null, href);
  }
});

test("resolves relative markdown file links against cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("components/AppShell.tsx#L42", "/home/me/project"),
    "/home/me/project/components/AppShell.tsx",
  );
});

test("a GitHub anchor with columns points at its lines", async () => {
  const { resolveLocalFileLink } = await loadSubject();
  const lines = (href) => resolveLocalFileLink(href, "/home/me/project")?.target?.lines;

  assert.deepEqual(lines("lib/a.ts#L10C5"), { start: 10, end: 10 });
  assert.deepEqual(lines("lib/a.ts#L10C5-L12C8"), { start: 10, end: 12 });
  assert.deepEqual(lines("lib/a.ts#L10-L12"), { start: 10, end: 12 });
  assert.equal(lines("lib/a.ts#L10Cx"), undefined);
});

test("does not let relative links escape cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("../outside.md", "/home/me/project"),
    null,
  );
});

test("resolves preview links from the file directory within the project root", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("../file.js", "/home/me/project/docs/nested", "/home/me/project"),
    "/home/me/project/docs/file.js",
  );
  assert.equal(
    resolveLocalFileHref("../../../outside.js", "/home/me/project/docs/nested", "/home/me/project"),
    null,
  );
});

test("does not treat app or external URLs as file links", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(resolveLocalFileHref("/api/files/home/me/project/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("https://example.com/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("ftp://example.com/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("//example.com/a.ts", "/home/me/project"), null);
});

test("decodes file URL paths once after parsing URL delimiters", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  for (const [href, expected] of [
    ["file:///home/me/project/C%23/report.html", "/home/me/project/C#/report.html"],
    ["file:///home/me/project/report%3F.html", "/home/me/project/report?.html"],
    ["file:///home/me/project/report%2520.html", "/home/me/project/report%20.html"],
    ["file:///home/me/project/report%20one.html?raw=1#L10", "/home/me/project/report one.html"],
    ["file:///C:/Users/me/C%23/report%2520.html", "C:/Users/me/C#/report%20.html"],
    ["file://server/share/C%23/report%2520.html", "//server/share/C#/report%20.html"],
  ]) {
    assert.equal(resolveLocalFileHref(href, "/home/me/project"), expected, href);
  }
});

test("resolves Windows file URLs without a synthetic leading slash", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("file:///C:/Users/me/project/file.txt:10", "C:/Users/me/project"),
    "C:/Users/me/project/file.txt",
  );
});

test("resolves UNC file URLs and backslash UNC paths", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("file://server/share/project/file.txt", "/home/me/project"),
    "//server/share/project/file.txt",
  );
  assert.equal(
    resolveLocalFileHref("\\\\server\\share\\project\\file.txt", "/home/me/project"),
    "//server/share/project/file.txt",
  );
});

test("reads the PDF page fragment from markdown links", async () => {
  const { parsePdfPageFragment } = await loadSubject();

  assert.equal(parsePdfPageFragment("/api/files/report.pdf?type=read#page=12"), 12);
  assert.equal(parsePdfPageFragment("file:///home/me/report.pdf#page=7"), 7);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#PAGE=3"), 3);
});

test("ignores fragments that are not a PDF page selector", async () => {
  const { parsePdfPageFragment } = await loadSubject();

  assert.equal(parsePdfPageFragment(undefined), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#L42"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#page=0"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#page=-1"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#page=abc"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#page=12&zoom=100"), null);
});

// A Windows session's bash tool prints a drive the way its shell spells it
// (`/d/work`), so a path quoted from a tool call — a written-file chip, a path in
// a reply — must land on `D:/work`, not on a `d` folder beside the cwd's drive.
// Off Windows `/d/work` is an ordinary folder and must stay one: the form of the
// base directory decides, never `process.platform`, because this module also
// runs in the browser.
const WINDOWS_CWD = String.raw`D:\work\pi-work`;

test("resolves shell-style drive paths below a Windows cwd", async () => {
  const { resolveLocalFilePath, resolveLocalFileHref } = await loadSubject();

  for (const shellPath of [
    "/d/work/pi-work/src/a.ts",
    "/mnt/d/work/pi-work/src/a.ts",
    "/cygdrive/d/work/pi-work/src/a.ts",
  ]) {
    assert.equal(resolveLocalFilePath(shellPath, WINDOWS_CWD), "D:/work/pi-work/src/a.ts", shellPath);
    assert.equal(resolveLocalFileHref(shellPath, WINDOWS_CWD), "D:/work/pi-work/src/a.ts", shellPath);
  }

  // Another drive, and the drive root in the form the native spelling resolves to.
  assert.equal(resolveLocalFilePath("/c/Users/me/a.ts", WINDOWS_CWD), "C:/Users/me/a.ts");
  assert.equal(resolveLocalFilePath("/d", WINDOWS_CWD), resolveLocalFilePath("D:/", WINDOWS_CWD));

  // Relative and UNC paths keep their meaning.
  assert.equal(resolveLocalFilePath("src/a.ts", WINDOWS_CWD), "D:/work/pi-work/src/a.ts");
  assert.equal(resolveLocalFilePath("//server/share/a.ts", WINDOWS_CWD), "//server/share/a.ts");
});

test("leaves a single-letter root folder alone below a POSIX cwd", async () => {
  const { resolveLocalFilePath, resolveLocalFileHref, normalizeShellDrivePath } = await loadSubject();

  assert.equal(resolveLocalFileHref("/d/work/a.ts", "/home/me/project"), "/d/work/a.ts");
  assert.equal(resolveLocalFilePath("/d/work/a.ts", "/home/me/project"), "/d/work/a.ts");
  assert.equal(resolveLocalFileHref("/home/me/a.ts", "/home/me/project"), "/home/me/a.ts");

  // The helper itself has no platform opinion; the callers decide.
  assert.equal(normalizeShellDrivePath("/d/work/a.ts"), "D:/work/a.ts");
  assert.equal(normalizeShellDrivePath("//server/share/a.ts"), "//server/share/a.ts");
  assert.equal(normalizeShellDrivePath("./d/a.ts"), "./d/a.ts");
});

test("resolves home-relative ~/x and ~\\x Markdown links, images and filesystem paths", async () => {
  const { resolveLocalFileHref, resolveLocalFileLink, resolveLocalFilePath } = await loadSubject();

  for (const [cwd, home] of [
    ["/home/alex/repo", "/home/alex"],
    ["/Users/alex/repo", "/Users/alex"],
    ["/root/work", "/root"],
    ["C:\\Users\\alex\\repo", "C:/Users/alex"],
  ]) {
    assert.equal(resolveLocalFileHref("~/repo/notes.md", cwd), `${home}/repo/notes.md`, cwd);
    assert.equal(resolveLocalFileHref("~/Desktop/shot.png", cwd), `${home}/Desktop/shot.png`, cwd);
    assert.equal(resolveLocalFileHref("~/Desktop/my%20shot.png", cwd), `${home}/Desktop/my shot.png`, cwd);
    assert.deepEqual(resolveLocalFileLink("~/notes.md#L12-L18", cwd), {
      path: `${home}/notes.md`,
      target: { page: undefined, lines: { start: 12, end: 18 } },
    });
    assert.deepEqual(resolveLocalFileLink("~/notes.md:12-18", cwd), {
      path: `${home}/notes.md`,
      target: { page: undefined, lines: { start: 12, end: 18 } },
    });
    assert.equal(resolveLocalFilePath("~/repo/notes.md", cwd), `${home}/repo/notes.md`, cwd);
    assert.equal(resolveLocalFilePath("~", cwd), home, cwd);
  }

  // Windows backslash spelling below a Windows home cwd.
  assert.equal(resolveLocalFileHref("~\\notes.md", "C:\\Users\\alex\\repo"), "C:/Users/alex/notes.md");
  assert.equal(resolveLocalFilePath("~\\notes.md", "C:\\Users\\alex\\repo"), "C:/Users/alex/notes.md");

  // File previews pass the file's directory as baseDir and the session cwd as relativeRoot.
  assert.deepEqual(resolveLocalFileLink("~/notes.md#L12-L18", "/Users/alex/repo/docs", "/Users/alex/repo"), {
    path: "/Users/alex/notes.md",
    target: { page: undefined, lines: { start: 12, end: 18 } },
  });
  assert.equal(resolveLocalFileHref("~/Desktop/shot.png", "/tmp", "/Users/alex/repo"), "/Users/alex/Desktop/shot.png");

  // Without a known home folder, never join ~/... onto baseDir as /srv/app/~/...
  for (const unknownBase of ["/srv/app", "D:\\work\\app", undefined]) {
    assert.equal(resolveLocalFileHref("~/repo/notes.md", unknownBase), null, String(unknownBase));
    assert.equal(resolveLocalFilePath("~/repo/notes.md", unknownBase), null, String(unknownBase));
  }
  assert.equal(resolveLocalFileHref("~\\repo\\notes.md", "D:\\work\\app"), null);
  assert.equal(resolveLocalFilePath("~\\repo\\notes.md", "D:\\work\\app"), null);

  // Only a standalone ~ segment means the home folder; ~draft.md stays relative.
  assert.equal(resolveLocalFileHref("~draft.md", "/Users/alex/repo"), "/Users/alex/repo/~draft.md");
  assert.equal(resolveLocalFilePath("~draft.md", "/Users/alex/repo"), "/Users/alex/repo/~draft.md");
});
