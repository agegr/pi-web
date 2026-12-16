import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const {
  grantHtmlPreview,
  htmlPreviewRoot,
  htmlPreviewUrl,
  lookupHtmlPreview,
  resolveHtmlPreviewFile,
  withHtmlPreviewPolyfill,
} = await jiti.import("./html-preview.ts");
const { SANDBOX_STORAGE_POLYFILL_SCRIPT } = await jiti.import("./html-sandbox-polyfill.ts");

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
  assert.equal(resolveHtmlPreviewFile(grant, [".pi", "notes.txt"]), path.join(base, ".pi/notes.txt"));
  assert.equal(resolveHtmlPreviewFile(grant, [".pi", "report", ".cache"]), null);
  assert.equal(resolveHtmlPreviewFile(grant, [".pi", "report", ".git", "x"]), null);
});

test("the page URL names the file below its root, each segment encoded", () => {
  assert.equal(
    htmlPreviewUrl("tok", "/p", "/p/my site/a#b.html"),
    "/api/html-preview/tok/my%20site/a%23b.html",
  );
});

test("the shim goes into the page's bytes, whatever ASCII-compatible encoding they use", () => {
  assert.equal(/^[\x00-\x7f]*$/.test(SANDBOX_STORAGE_POLYFILL_SCRIPT), true, "the shim is ASCII");
  const gbk = Buffer.from([...Buffer.from("<html><head><title>"), 0xd6, 0xd0, 0xce, 0xc4, ...Buffer.from("</title></head></html>")]);
  const out = withHtmlPreviewPolyfill(gbk);
  const expected = Buffer.concat([Buffer.from("<html><head>"), Buffer.from(SANDBOX_STORAGE_POLYFILL_SCRIPT), gbk.subarray(12)]);
  assert.deepEqual(out, expected);

  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("<!doctype html><p>é</p>")]);
  const withBom = withHtmlPreviewPolyfill(bom);
  assert.deepEqual(withBom.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  assert.equal(withBom.toString("utf8"), `﻿<!doctype html>${SANDBOX_STORAGE_POLYFILL_SCRIPT}<p>é</p>`);

  const utf16 = Buffer.from("﻿<html></html>", "utf16le");
  assert.equal(withHtmlPreviewPolyfill(utf16), utf16);
});
