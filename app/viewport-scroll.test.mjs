import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const css = await readFile(new URL("./globals.css", import.meta.url), "utf8");
const hook = await readFile(new URL("../hooks/useViewportHeight.ts", import.meta.url), "utf8");

const rootRule = css.match(/\nhtml, body \{([^}]*)\}/)?.[1] ?? "";

test("the root document stays pannable for a pinch-zoomed page", () => {
  assert.ok(rootRule, "html, body rule is missing");
  assert.doesNotMatch(rootRule, /overflow:\s*hidden/, "the root must not lock document scrolling");
  assert.match(rootRule, /overscroll-behavior:\s*contain/, "the root keeps its own overscroll");
});

test("the viewport hook sizes the shell and never resets the page", () => {
  assert.doesNotMatch(hook, /scrollTo\(\s*0\s*,\s*0\s*\)/, "a page reset blocks native panning");
});

test("the root and panes contain overscroll at 100% and release it while zoomed", () => {
  assert.match(css, /:where\(\.chat-transcript,[^)]*\) \{\s*overscroll-behavior: contain;/);
  assert.match(css, /html\[data-zoomed\],[\s\S]*?html\[data-zoomed\] body \{\s*overscroll-behavior: auto;/);
  assert.match(css, /html\[data-zoomed\] :where\(\.chat-transcript,[^)]*\) \{\s*overscroll-behavior: auto;/);
});
