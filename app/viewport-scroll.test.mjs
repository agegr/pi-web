import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const css = await readFile(new URL("./globals.css", import.meta.url), "utf8");
const hook = await readFile(new URL("../hooks/useViewportHeight.ts", import.meta.url), "utf8");

const rootRule = css.match(/\nhtml, body \{([^}]*)\}/)?.[1] ?? "";
const zoomedRule = css.match(/\nhtml\[data-zoomed\],\s*\nhtml\[data-zoomed\] body \{([^}]*)\}/)?.[1] ?? "";

test("100% keeps the root's own scroll lock and overscroll", () => {
  assert.ok(rootRule, "html, body rule is missing");
  assert.match(rootRule, /overflow:\s*hidden/, "the unzoomed page keeps the document's scroll lock");
  assert.match(rootRule, /overscroll-behavior:\s*none/, "the unzoomed page keeps no pull-to-refresh or swipe navigation");
});

test("only a zoomed page releases the root lock, so a pinch pan can reach the document", () => {
  assert.ok(zoomedRule, "the html[data-zoomed] rule is missing");
  assert.match(zoomedRule, /overflow:\s*visible/, "a zoomed page must not be held by the root overflow");
  assert.match(zoomedRule, /overscroll-behavior:\s*auto/, "a zoomed page's edge may chain");
});

test("the release is limited to the zoomed-in state and nowhere else", () => {
  assert.match(hook, /if \(isZoomedIn\) root\.dataset\.zoomed = "true";/, "zoom sets the release");
  assert.match(hook, /else delete root\.dataset\.zoomed;/, "100% takes it back");
  // Panes are not released on their own: the root lock above already contains
  // them, so a zoom-aware pane rule would only add a second, wider release.
  assert.doesNotMatch(css, /html\[data-zoomed\] :where\(/, "no pane-level zoom release");
});
