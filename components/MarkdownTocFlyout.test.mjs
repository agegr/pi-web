import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { MarkdownTocFlyout } = await jiti.import("./MarkdownTocFlyout.tsx");
const flyoutSource = await readFile(new URL("./MarkdownTocFlyout.tsx", import.meta.url), "utf8");
const fileViewerSource = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};

const headings = [
  { level: 2, indent: 0, text: "Overview", anchor: "overview", index: 0 },
  { level: 3, indent: 1, text: "Architecture", anchor: "architecture", index: 1 },
  { level: 4, indent: 2, text: "Details", anchor: "details", index: 2 },
];

function renderFlyout(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(MarkdownTocFlyout, {
    headings,
    activeIndex: 1,
    onSelect: noop,
    onClose: noop,
    ...props,
  })));
}

test("renders filter input, normalized indentation, and active section state", () => {
  const html = renderFlyout();
  assert.match(html, /role="dialog" aria-label="Table of contents" class="file-viewer-toc-flyout"/);
  assert.match(html, /class="file-viewer-toc-filter-input"/);
  assert.match(html, /placeholder="Filter sections…"/);
  assert.match(html, /class="file-viewer-toc-item is-top" style="--toc-indent:0"[^>]*><span class="file-viewer-toc-item-label">Overview<\/span>/);
  assert.match(html, /data-toc-level="3" data-toc-active="true" aria-current="location"[^>]*class="file-viewer-toc-item is-active" style="--toc-indent:1"/);
  assert.match(html, /style="--toc-indent:2"[^>]*><span class="file-viewer-toc-item-label">Details<\/span>/);
});

test("renders empty-state message when no headings match", () => {
  const html = renderFlyout({ headings: [] });
  assert.match(html, /class="file-viewer-toc-empty" role="status">No matching sections<\/div>/);
});

test("closes on click, clears filter before closing on Escape, and hooks into FileViewer markdown preview", () => {
  // Capture-phase Escape stops global agent abort and clears non-empty filter first.
  assert.match(flyoutSource, /document\.addEventListener\("keydown", handleKeyDown, true\)/);
  assert.match(flyoutSource, /event\.preventDefault\(\);\s*event\.stopPropagation\(\);/);
  assert.match(flyoutSource, /if \(filterQueryRef\.current\)/);

  // FileViewer shows the TOC button only in markdown preview with headings, and closes on click.
  assert.match(fileViewerSource, /!editing && isMarkdown && effectiveDisplayMode === "preview" && tocHeadings\.length > 0/);
  assert.match(fileViewerSource, /scrollToMarkdownHeading\(contentRef\.current, previewRef\.current, item\);\s*\}\s*setTocOpen\(false\);/);

  // CSS tokens and reduced-motion / coarse-pointer rules exist after .file-viewer-icon-button.
  assert.ok(css.indexOf(".file-viewer-toc-flyout {") > css.indexOf(".file-viewer-icon-button {"));
  assert.match(css, /\.file-viewer-toc-flyout[\s\S]*prefers-reduced-motion: reduce/);
});
