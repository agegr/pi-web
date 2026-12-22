import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const {
  grantHtmlPreview,
  htmlPreviewCharset,
  htmlPreviewRoot,
  htmlPreviewUrl,
  lookupHtmlPreview,
  resolveHtmlPreviewFile,
  htmlPreviewPage,
} = await jiti.import("./html-preview.ts");
const { SANDBOX_STORAGE_POLYFILL_SCRIPT } = await jiti.import("./html-sandbox-polyfill.ts");
const { HTML_PREVIEW_PICK_SCRIPT } = await jiti.import("./html-preview-pick.ts");
const SCRIPTS = SANDBOX_STORAGE_POLYFILL_SCRIPT + HTML_PREVIEW_PICK_SCRIPT;

function tree(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-html-preview-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const write = (relative, text = relative) => {
    const file = path.join(base, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  return { base, write };
}

test("a grant is reused for the same folder, slides on use and expires when idle", () => {
  globalThis.__piHtmlPreviewGrants = undefined;
  const token = grantHtmlPreview("/p", "/p/site", 0);
  assert.match(token, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(grantHtmlPreview("/p", "/p/site", 1), token);
  assert.notEqual(grantHtmlPreview("/p", "/p/other", 1), token);
  assert.equal(lookupHtmlPreview(token, 29 * 60_000)?.root, "/p");
  assert.equal(lookupHtmlPreview(token, 58 * 60_000)?.entryDir, "/p/site");
  assert.equal(lookupHtmlPreview(token, 89 * 60_000), null);
  assert.equal(lookupHtmlPreview("unknown", 0), null);
});

test("the oldest grant goes first once the table is full", () => {
  globalThis.__piHtmlPreviewGrants = undefined;
  const first = grantHtmlPreview("/p", "/p/0", 0);
  const second = grantHtmlPreview("/p", "/p/1", 0);
  lookupHtmlPreview(first, 1);
  for (let i = 2; i <= 200; i++) grantHtmlPreview("/p", `/p/${i}`, 2);
  assert.ok(lookupHtmlPreview(first, 3), "a grant used again is kept");
  assert.equal(lookupHtmlPreview(second, 3), null);
});

test("the root is the deepest allowed folder holding the file", (t) => {
  const { base, write } = tree(t);
  const file = write("repo/worktree/site/index.html");
  const roots = new Set([base, path.join(base, "repo"), path.join(base, "repo/worktree"), path.join(base, "elsewhere")]);
  assert.equal(htmlPreviewRoot(file, roots), path.join(base, "repo/worktree"));
  assert.equal(htmlPreviewRoot(file, new Set([path.join(base, "elsewhere")])), null);
});

test("a root holding the home folder gives way to the page's own folder", (t) => {
  const { base, write } = tree(t);
  const home = path.join(base, "home");
  const file = write("home/Downloads/page.html");
  const top = write("home/page.html");
  const project = path.join(home, "project");
  write("home/project/site/index.html");
  // A session in `~`, or in `/` through the picker: the page reads its own folder only.
  assert.equal(htmlPreviewRoot(file, new Set([home]), home), path.join(home, "Downloads"));
  assert.equal(htmlPreviewRoot(file, new Set([base]), home), path.join(home, "Downloads"));
  // A page in home itself gets no grant and is previewed on its own.
  assert.equal(htmlPreviewRoot(top, new Set([home]), home), null);
  // A project below home is unaffected.
  assert.equal(htmlPreviewRoot(path.join(project, "site/index.html"), new Set([home, project]), home), project);
});

test("a grant reads its root, up from the page too, but no dot entries or links out", (t) => {
  const { base, write } = tree(t);
  const root = path.join(base, "project");
  write("project/site/index.html");
  const css = write("project/site/style.css");
  const shared = write("project/shared/app.js");
  write("project/.env");
  write("project/site/.secret");
  write("project/.git/config");
  write("outside.txt");
  fs.symlinkSync(path.join(base, "outside.txt"), path.join(root, "site/out.txt"));
  fs.symlinkSync(path.join(root, ".env"), path.join(root, "site/env.txt"));
  const grant = { token: "t", root, entryDir: path.join(root, "site"), expiresAt: Infinity };

  assert.equal(resolveHtmlPreviewFile(grant, ["site", "style.css"]), css);
  assert.equal(resolveHtmlPreviewFile(grant, ["shared", "app.js"]), shared);
  for (const segments of [
    [],
    [".env"],
    ["site", ".secret"],
    [".git", "config"],
    ["site", "..", "..", "outside.txt"],
    ["..", "outside.txt"],
    ["site/../.env"],
    ["site", "out.txt"],
    ["site", "env.txt"],
    ["site", "missing.css"],
  ]) {
    assert.equal(resolveHtmlPreviewFile(grant, segments), null, segments.join("/"));
  }
});

test("dot folders on the way to the page are covered, .git never", (t) => {
  const { base, write } = tree(t);
  const css = write(".pi/report/style.css");
  write(".pi/notes.txt");
  write(".pi/report/.cache");
  write(".pi/report/.git/x");
  const grant = { token: "t", root: base, entryDir: path.join(base, ".pi/report"), expiresAt: Infinity };
  assert.equal(resolveHtmlPreviewFile(grant, [".pi", "report", "style.css"]), css);
  // Beside the page's dot folder is outside it: `.pi/mcp.json`, `~/.pi/agent/auth.json`.
  assert.equal(resolveHtmlPreviewFile(grant, [".pi", "notes.txt"]), null);
  assert.equal(resolveHtmlPreviewFile(grant, [".pi", "report", ".cache"]), null);
  assert.equal(resolveHtmlPreviewFile(grant, [".pi", "report", ".git", "x"]), null);
});

test("the answer names the page's own charset, else UTF-8 when the bytes are UTF-8", () => {
  assert.equal(htmlPreviewCharset(Buffer.from("<!doctype html><p>caf\u00e9 \u4f60\u597d</p>")), "utf-8");
  assert.equal(htmlPreviewCharset(Buffer.from("<p>plain ascii</p>")), "utf-8");
  assert.equal(htmlPreviewCharset(Buffer.from('<head><meta charset="GBK"><title>x</title>')), "GBK");
  assert.equal(
    htmlPreviewCharset(Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">')),
    "Shift_JIS",
  );
  // Undeclared and not UTF-8: left to the browser, as before.
  assert.equal(htmlPreviewCharset(Buffer.from([0x3c, 0x70, 0x3e, 0xd6, 0xd0, 0xce, 0xc4])), null);
  // A BOM wins over the header.
  assert.equal(htmlPreviewCharset(Buffer.from([0xef, 0xbb, 0xbf, 0x3c, 0x70, 0x3e])), null);
});

test("a declared UTF-16 or x-user-defined is named as a browser reads it from a meta tag", () => {
  for (const label of ["utf-16", "UTF-16LE", "utf-16be", "unicode", " utf-16 "]) {
    assert.equal(htmlPreviewCharset(Buffer.from(`<meta charset="${label}"><p>caf\u00e9</p>`)), "utf-8", label);
  }
  assert.equal(
    htmlPreviewCharset(Buffer.from('<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=unicode"><p>x</p>')),
    "utf-8",
  );
  assert.equal(htmlPreviewCharset(Buffer.from('<meta charset="x-user-defined"><p>x</p>')), "windows-1252");
  // Node has no decoder for this one, browsers do.
  assert.equal(htmlPreviewCharset(Buffer.from('<meta charset="iso-8859-16"><p>x</p>')), "iso-8859-16");
});

test("only a meta tag that declares an encoding counts", () => {
  assert.equal(htmlPreviewCharset(Buffer.from('<!-- <meta charset="gb2312"> --><meta charset="utf-8">\u00e9')), "utf-8");
  assert.equal(htmlPreviewCharset(Buffer.from('<script>"<meta charset=gbk>"</script><p>\u00e9</p>')), "utf-8");
  assert.equal(htmlPreviewCharset(Buffer.from('<meta name="description" content="What charset=gbk means"><p>\u00e9</p>')), "utf-8");
  assert.equal(htmlPreviewCharset(Buffer.from('<meta name="viewport" content="width=1"><meta charset=GBK><p>x</p>')), "GBK");
  // A label no header could carry is no label.
  assert.equal(htmlPreviewCharset(Buffer.from('<meta charset="a\nb"><p>\u00e9</p>')), "utf-8");
});

test("the page URL names the file below its root, each segment encoded", () => {
  assert.equal(
    htmlPreviewUrl("tok", "/p", "/p/my site/a#b.html"),
    "/api/html-preview/tok/my%20site/a%23b.html",
  );
});

test("the shim, the picker and the line tags go into the page's bytes, whatever ASCII-compatible encoding they use", () => {
  assert.equal(/^[\x00-\x7f]*$/.test(SCRIPTS), true, "the scripts are ASCII");
  const gbk = Buffer.from([...Buffer.from("<html><head><title>"), 0xd6, 0xd0, 0xce, 0xc4, ...Buffer.from("</title></head></html>")]);
  const out = htmlPreviewPage(gbk);
  const expected = Buffer.concat([
    Buffer.from(`<html data-pi-l="1"><head data-pi-l="1">${SCRIPTS}<title data-pi-l="1">`),
    gbk.subarray(19),
  ]);
  assert.deepEqual(out, expected);

  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("<!doctype html>\n<p>é</p>")]);
  const withBom = htmlPreviewPage(bom);
  assert.deepEqual(withBom.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  assert.equal(withBom.toString("utf8"), `\ufeff<!doctype html>\n${SCRIPTS}<p data-pi-l="2">é</p>`);

  const utf16 = Buffer.from("\ufeff<html></html>", "utf16le");
  assert.equal(htmlPreviewPage(utf16), utf16);
});
