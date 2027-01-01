import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { DiffView, PreviewHeader, SplitDiffView, highlightedSourceView, lightweightSourceRows } = await jiti.import("./FileViewer.tsx");
const {
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  FILE_PINNED_LINE_NUMBER_STYLE,
  SOURCE_HIGHLIGHT_MAX_CHARS,
  SOURCE_HIGHLIGHT_MAX_LINES,
  SPLIT_DIFF_MIN_WIDTH,
  fileHasPreview,
  fileSourceView,
  isSelectAllKey,
} = await jiti.import("@/lib/file-viewer-source");
const { HTML_PREVIEW_MAX_BYTES } = await jiti.import("@/lib/file-types");
const { loadPrismLanguage } = await jiti.import("@/lib/prism-languages");

const source = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");
const css = (await readFile(new URL("../app/globals.css", import.meta.url), "utf8")).replace(/\r\n/g, "\n");

/** The declarations of one rule in globals.css. */
function cssRule(selector) {
  const start = css.indexOf(`\n${selector} {\n`);
  assert.notEqual(start, -1, selector);
  const body = css.slice(css.indexOf("{", start), css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/^\s*([\w-]+): (.*);$/gm)].map(([, name, value]) => [name, value]));
}

/**
 * TextFileViewer's source views for a loaded file, without mounting the
 * file-fetching component: the lightweight rows (null when the file does not
 * take them) and the highlighted element.
 */
function render(data, displayMode, hasGitDiff = false, isDeletedDiff = false, wrapLines = false, filePath = "/tmp/file.txt", targetLines = undefined) {
  const sourceLines = data.content.split("\n");
  const { language, useLightweightSource } = fileSourceView({ data, filePath, displayMode, hasGitDiff, isDeletedDiff, lineCount: sourceLines.length });
  return {
    lightweightSourceLines: useLightweightSource ? lightweightSourceRows(sourceLines, targetLines) : null,
    highlightedSource: highlightedSourceView({ content: data.content, language, prismReady: true, isDark: false, wrapLines, targetLines }),
  };
}

/** The element tree a component returns, its hooks run inside a real render. */
function elementOf(Component, props) {
  let tree;
  function Capture() {
    tree = Component(props);
    return null;
  }
  renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Capture)));
  return tree;
}

test("lightweight source rows are skipped for highlighted, diff, and preview views", () => {
  // Execute the source-view calculations without mounting the file-fetching component.
  const rows = (...args) => render(...args).lightweightSourceLines;
  const large = { content: "line\n".repeat(1_000), language: "text" };

  assert.equal(rows({ ...large, content: "line\n".repeat(999) }, "source"), null);
  assert.equal(rows(large, "diff", true), null);
  assert.equal(rows(large, "source", true, true), null);
  for (const language of ["html", "markdown"]) {
    assert.equal(rows({ ...large, language }, "preview"), null);
  }
  // A CSV/TSV table previews a loaded prefix too; markdown waits for the whole file.
  assert.equal(rows({ ...large, truncated: true }, "preview", false, false, false, "/tmp/data.csv"), null);
  // A binary file has no Preview, whatever its extension (#1401).
  assert.equal(rows({ ...large, binary: true }, "preview", false, false, false, "/tmp/data.csv").length, 1_001);
  assert.equal(rows({ ...large, language: "html", binary: true }, "preview").length, 1_001);
  assert.equal(rows({ ...large, language: "markdown", truncated: true }, "preview").length, 1_001);
  // A partly loaded HTML file previews too: the preview fetches it whole.
  assert.equal(rows({ ...large, language: "html", truncated: true, size: 900 * 1024 }, "preview"), null);
  for (const mode of ["source", "diff", "preview"]) {
    const modeRows = rows(large, mode);
    assert.equal(modeRows.length, 1_001, `${mode} must retain its source fallback`);
    assert.equal(modeRows[0].props["data-line-number"], 1);
    assert.equal(modeRows[0].props.children[1].props.children, "line");
  }
  // Thousands of rows: their styles are classes, wrapping too.
  assert.doesNotMatch(renderToStaticMarkup(rows(large, "source")[0]), / style=/);
  assert.match(source, /className=\{\["file-source-view is-lightweight", wrapLines && "is-wrapped", sourceLines\.length <= SOURCE_HIGHLIGHT_MAX_LINES && "is-pinned"\]/);
  assert.equal(cssRule(".is-lightweight > .file-source-line > .file-source-line-content")["white-space"], "pre");
  assert.equal(cssRule(".is-lightweight.is-wrapped > .file-source-line > .file-source-line-content")["white-space"], "pre-wrap");

  // A link's lines are marked, and only those.
  const marked = rows({ ...large, content: "line\n".repeat(1_200) }, "source", false, false, false, "/tmp/file.txt", { start: 10, end: 12 })
    .filter((row) => row.props.className.includes("is-link-target"))
    .map((row) => row.props["data-line-number"]);
  assert.deepEqual(marked, [10, 11, 12]);
});

test("a file past SOURCE_HIGHLIGHT_MAX_CHARS characters takes the plain rows, its gutter still pinned", () => {
  const view = (content) => fileSourceView({ data: { content, language: "json" }, filePath: "/tmp/data.json", displayMode: "source", hasGitDiff: false, isDeletedDiff: false, lineCount: content.split("\n").length });
  // One minified line: Prism's cost follows the characters, whatever the line count.
  assert.equal(view("1".repeat(SOURCE_HIGHLIGHT_MAX_CHARS)).useLightweightSource, false);
  assert.equal(view("1".repeat(SOURCE_HIGHLIGHT_MAX_CHARS + 1)).useLightweightSource, true);
  // Its view takes `is-pinned`, whose rule adds FILE_PINNED_LINE_NUMBER_STYLE's own properties.
  assert.deepEqual(cssRule(".is-lightweight.is-pinned > .file-source-line > :first-child"), {
    position: FILE_PINNED_LINE_NUMBER_STYLE.position,
    left: `${FILE_PINNED_LINE_NUMBER_STYLE.left}`,
    "z-index": `${FILE_PINNED_LINE_NUMBER_STYLE.zIndex}`,
  });
});

/** The rows the Source view's renderer draws from the token rows the highlighter hands it. */
function rendererRows(element) {
  let rows;
  renderToStaticMarkup(React.cloneElement(element, {
    renderer: (props) => {
      const rendered = element.props.renderer(props);
      rows = rendered.type(rendered.props);
      return null;
    },
  }));
  return rows;
}

test("a source row whose tokens change in number is a new row, so React never inserts them one by one", async () => {
  await loadPrismLanguage("json");
  const content = '{"a": [1, 2, {"b": "c"}]}\nplain';
  const view = (prismReady) => highlightedSourceView({ content, language: "json", prismReady, isDark: false, wrapLines: false, targetLines: undefined });
  const plain = rendererRows(view(false));
  const highlighted = rendererRows(view(true));
  // The language arriving after the plain text turns the first line's one text into many
  // tokens: updated in place, each new token scanned past the other new ones for its place,
  // which held the page for 16-24 s on one 256 KB line.
  assert.notEqual(highlighted[0].key, plain[0].key);
  // A line whose tokens stay as they were keeps its row (and a selection in it).
  assert.equal(highlighted[1].key, plain[1].key);
  assert.deepEqual(highlighted.map((row) => row.props["data-line-number"]), [1, 2]);
});

test("a diff past SOURCE_HIGHLIGHT_MAX_CHARS shown characters stays plain, as the Source view does", () => {
  const patch = (line) => ["--- a/m.min.js", "+++ b/m.min.js", "@@ -1 +1 @@", `-${line}`, `+${line};`].join("\n");
  const props = (line) => ({ patch: patch(line), language: "javascript", prismReady: true, isDark: false, wrapLines: false });
  // A changed minified line: its old and new text are both shown and both count.
  const fits = "x".repeat(SOURCE_HIGHLIGHT_MAX_CHARS / 2 - 1);
  const over = "x".repeat(SOURCE_HIGHLIGHT_MAX_CHARS / 2);
  const stackedText = (line) => elementOf(DiffView, props(line)).props.children[0].props.children[0].props.children[2].props.children;
  const splitText = (line) => elementOf(SplitDiffView, props(line)).props.children[0].props.children[2].props.children;
  assert.equal(typeof stackedText(fits), "object");
  assert.equal(stackedText(over), over);
  assert.equal(typeof splitText(fits), "object");
  assert.equal(splitText(over), over);
});

test("a changed word is marked inside its token, in the token's colors, in both layouts", async () => {
  await loadPrismLanguage("javascript");
  const patch = ["--- a/a.js", "+++ b/a.js", "@@ -1,2 +1,2 @@", " keep();", '-const value = "old";', '+const value = "new";'].join("\n");
  for (const layout of ["stacked", "split"]) {
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(DiffView, {
      patch, layout, language: "javascript", prismReady: true, isDark: false, wrapLines: false,
    })));
    // The string stays one token; the mark is inside it and adds only its class.
    assert.match(html, /<span class="token"[^>]*>&quot;<span class="diff-word-removed">old<\/span>&quot;<\/span>/, layout);
    assert.match(html, /<span class="token"[^>]*>&quot;<span class="diff-word-added">new<\/span>&quot;<\/span>/, layout);
    assert.equal(html.split("diff-word-").length - 1, 2, layout);
  }
});

test("the diff view wraps when the viewer wraps, and the key reaches the diff", () => {
  const diffView = source.slice(source.indexOf("function DiffView"), source.indexOf("function ImageViewer"));
  assert.notEqual(source.indexOf("function DiffView"), -1);

  // Wrapped: the box stops being the widest line's width and the row's text
  // column gives way instead of pushing a horizontal scrollbar.
  assert.match(diffView, /width: wrapLines \? "100%" : "max-content"/);
  assert.match(diffView, /whiteSpace: wrapLines \? "pre-wrap" : "pre"/);
  assert.match(diffView, /overflowWrap: wrapLines \? "anywhere" : "normal"/);
  assert.match(diffView, /flexShrink: wrapLines \? 1 : 0/);
  // Unwrapped stays exactly as before: one line per row, sideways scroll. The
  // +/- marker column never shrinks either way.
  assert.match(diffView, /padding: "0 6px",[\s\S]{0,160}flexShrink: 0/);
  assert.match(source, /<MemoizedDiffView[\s\S]{0,200}patch=\{gitDiff\.patch!\}[\s\S]{0,200}wrapLines=\{wrapLines\}[\s\S]{0,200}language=\{language\}[\s\S]{0,200}prismReady=\{prismReady\}[\s\S]{0,200}isDark=\{isDark\}[\s\S]{0,200}\/>/);

  // The wrap control is offered for the diff, the source and the editor, never
  // for a rendered preview (markdown, HTML, table), where there are no lines to wrap.
  assert.match(source, /\(editing \|\| effectiveDisplayMode === "source" \|\| \(effectiveDisplayMode === "diff" && diffLayout === "stacked"\)\) && !isBinary/);
});

test("a highlighted diff line keeps the row's line box, wrap and background", async () => {
  const lineCode = await readFile(new URL("./HighlightedText.tsx", import.meta.url), "utf8");
  const customStyle = lineCode.slice(lineCode.indexOf("customStyle={{"), lineCode.indexOf("}}", lineCode.indexOf("customStyle={{")));
  // The theme's <pre> rules land on the inline wrapper: vs draws a border, both
  // set their own font and `white-space: pre`, which grew every row by a pixel
  // or two and kept a wrapped long line on one row.
  for (const rule of [/border: 0/, /fontFamily: "inherit"/, /lineHeight: "inherit"/, /whiteSpace: "inherit"/]) {
    assert.match(customStyle, rule);
  }
  // vs colors <pre> with backgroundColor: the shorthand beside it left a white
  // box behind each line after a dark-to-light switch (as #1060 in the source view).
  assert.match(customStyle, /backgroundColor: "transparent"/);
  assert.doesNotMatch(customStyle, /\bbackground:/);
  // The code span's own white-space comes from the highlighter.
  assert.match(lineCode, /wrapLongLines=\{wrapLines\}/);
  // Unrelated renders reuse the tokens instead of running Prism on every line.
  assert.match(lineCode, /const HighlightedText = memo\(function HighlightedText/);
  assert.match(source, /const MemoizedDiffView = memo\(DiffView\);/);
});

test("partly loaded HTML previews up to the HTML cap; partly loaded markdown does not", () => {
  const hasPreview = (data, isHtml, isMarkdown, isDelimitedTable, cap) => {
    assert.equal(cap, HTML_PREVIEW_MAX_BYTES);
    return fileHasPreview(data, isHtml, isMarkdown, isDelimitedTable);
  };
  const cap = 10 * 1024 * 1024;
  const partial = { truncated: true, size: 900 * 1024 };

  assert.equal(hasPreview(partial, true, false, false, cap), true);
  assert.equal(hasPreview({ ...partial, size: cap + 1 }, true, false, false, cap), false);
  assert.equal(hasPreview({ truncated: false, size: cap + 1 }, true, false, false, cap), true);
  assert.equal(hasPreview(partial, false, true, false, cap), false);
  assert.equal(hasPreview({ ...partial, size: cap + 1 }, false, false, true, cap), true);
});

test("a partly loaded file's line count says there are more", async () => {
  const { lineCountLabel } = await jiti.import("./FileViewer.tsx");
  assert.equal(lineCountLabel(4100, true), "4100+ lines");
  assert.equal(lineCountLabel(48000, false), "48000 lines");
  assert.match(source, /lineCountLabel\(lines\.length, data\.truncated\)/);
});

test("the line-number gutter is pinned only in views of at most SOURCE_HIGHLIGHT_MAX_LINES rows", () => {
  // Use the module's own style constants (the numbers in the highlighted, plain
  // and diff views all come from these), the highlighted and lightweight source
  // elements and the Diff view's rows, instead of matching the component's text.
  const [codeStyle, gutterStyle, pinnedStyle, maxRows] = [FILE_CODE_STYLE, FILE_LINE_NUMBER_STYLE, FILE_PINNED_LINE_NUMBER_STYLE, SOURCE_HIGHLIGHT_MAX_LINES];

  // Build the source views without mounting the file-fetching component, with
  // the real gutter styles in place.
  const { highlightedSource } = render({ content: "line\n".repeat(1_000), language: "text" }, "source");
  // The Diff view's first row number, with every row an added line.
  const diffNumberStyle = (rowCount) => {
    const patch = [
      "--- a/file.txt",
      "+++ b/file.txt",
      `@@ -0,0 +1,${rowCount} @@`,
      ...Array.from({ length: rowCount }, () => "+line"),
    ].join("\n");
    return elementOf(DiffView, { patch, wrapLines: false }).props.children[0].props.children[0].props.children[0].props.style;
  };

  // The pinned gutter is the same column, pinned to the left edge of the
  // viewer's `overflow: auto` content box above the tokens that slide behind it.
  for (const [key, value] of Object.entries(gutterStyle)) assert.equal(pinnedStyle[key], value, key);
  assert.equal(pinnedStyle.position, "sticky");
  assert.equal(pinnedStyle.left, 0);
  assert.ok(pinnedStyle.zIndex >= 1, "the pinned gutter must stack above the scrolling text");
  // Views of at most SOURCE_HIGHLIGHT_MAX_LINES rows pin it: the highlighted
  // Source view (never longer) and a diff up to that many rows.
  assert.deepEqual(highlightedSource.props.lineNumberStyle, pinnedStyle);
  assert.equal(diffNumberStyle(maxRows), pinnedStyle);
  assert.equal(diffNumberStyle(maxRows + 1), gutterStyle);
  // The plain fallback has more rows than that by definition, and the browser
  // repositions every sticky cell on each scroll: its numbers stay unpinned.
  // Their class draws the same gutter as the inline style.
  const unitless = new Set(["fontWeight", "lineHeight", "flexShrink"]);
  assert.deepEqual(
    cssRule(".is-lightweight > .file-source-line > :first-child"),
    Object.fromEntries(Object.entries(gutterStyle).map(([key, value]) => [
      key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
      typeof value === "number" && !unitless.has(key) ? `${value}px` : String(value),
    ])),
  );
  assert.equal(gutterStyle.position, undefined);

  // The gutter repeats the code line's height in px, so a code-font change
  // without it puts the numbers off the line boxes they belong to.
  assert.equal(parseFloat(gutterStyle.lineHeight), Number((codeStyle.fontSize * codeStyle.lineHeight).toFixed(1)));
});

test("a recording of an hour or more shows its hours, as the player under it does", async () => {
  const { formatDuration } = await jiti.import("./FileViewer.tsx");
  assert.equal(formatDuration(7.4), "0:07");
  assert.equal(formatDuration(3599.4), "59:59");
  assert.equal(formatDuration(3599.6), "1:00:00");
  assert.equal(formatDuration(5405), "1:30:05");
  assert.equal(formatDuration(Infinity), "");
});

test("the split diff sets each old line beside the line that replaced it", () => {
  const patch = [
    "--- a/app.ts",
    "+++ b/app.ts",
    "@@ -1,3 +1,4 @@",
    " keep",
    "-old one",
    "-old two",
    "+new one",
    "+new two",
    "+added",
    " end",
  ].join("\n");
  const view = elementOf(SplitDiffView, { patch, language: "text", prismReady: false, isDark: false });
  const cells = view.props.children;
  const text = (cell) => cell.props.children[2].props.children;
  const number = (cell) => cell.props.children[0].props.children;
  // Two cells a row: left the old file, right the new one.
  assert.deepEqual(cells.map(text), ["keep", "keep", "old one", "new one", "old two", "new two", " ", "added", "end", "end"]);
  assert.deepEqual(cells.map(number), [1, 1, 2, 2, 3, 3, "", 4, 4, 5]);

  // Two equal halves of the box, lines wrapping inside them: an unwrapped
  // column as wide as the longest line pushed the new side off a narrow panel.
  assert.equal(view.props.style.gridTemplateColumns, "minmax(0, 1fr) minmax(0, 1fr)");
  assert.equal(view.props.style.width, undefined);
  assert.equal(cells[0].props.children[2].props.style.whiteSpace, "pre-wrap");
});

test("the diff takes two columns only where the viewer's own box has room for them", () => {
  // The box's width decides, never the window's: a desktop window holds a file
  // panel as narrow as a phone.
  assert.match(source, /setLayout\(box\.clientWidth >= SPLIT_DIFF_MIN_WIDTH \? "split" : "stacked"\)/);
  assert.match(source, /const boxDiffLayout = useDiffLayout\(contentBox\);/);
  // A file created or deleted whole stays in one column: the other would be empty.
  assert.match(source, /const diffLayout: DiffLayout = diffOneSided \? "stacked" : boxDiffLayout;/);
  assert.match(source, /ref=\{attachContentBox\}\s+className="file-viewer-content"/);
  assert.match(source, /<MemoizedDiffView[\s\S]{0,400}layout=\{diffLayout\}[\s\S]{0,40}\/>/);
  // The panel's default width on a desktop (at least 360px, 42% of the window:
  // 538px at 1280) splits; a phone's 390px panel does not.
  const minWidth = SPLIT_DIFF_MIN_WIDTH;
  assert.ok(minWidth <= 0.42 * 1280 && minWidth > 390);
});

test("a media preview's long path gives way to its Download button, as the text viewer's does", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(PreviewHeader, {
    filePath: "/work/docs/screenshots/settings.png",
    cwd: "/work",
    watching: true,
    metadata: ["png", null, "1.2 MB"],
  })));
  assert.match(html, /<span class="file-viewer-path"[^>]*>docs\/screenshots\/settings\.png<\/span>/);
  assert.match(html, /<span class="file-viewer-meta"[^>]*>png \u00b7 1\.2 MB<\/span>/);
  assert.match(html, /download="settings\.png"/);
  const path = cssRule(".file-viewer-path");
  assert.equal(path["white-space"], "nowrap");
  assert.equal(path["text-overflow"], "ellipsis");
  // The image, audio, video and document viewers all use it.
  assert.equal(source.match(/<PreviewHeader\s/g)?.length, 4);
});

test("a Markdown preview is parsed again only for its own changes", () => {
  // The viewer renders with every update of the shell (a session switched, Settings opened),
  // and parsing a 64 KB document takes 150 ms or more each time.
  assert.match(source, /const MemoizedMarkdown = memo\(ReactMarkdown\);/);
  assert.doesNotMatch(source, /<ReactMarkdown\b/);
  // Its props keep their identity across those renders: no inline arrays, objects or functions.
  const props = source.match(/<MemoizedMarkdown\s([\s\S]*?)>\s*\{markdownPreview\}/)?.[1];
  assert.ok(props, "the preview is found");
  assert.doesNotMatch(props, /=>|=\{[[{]/);
});

test("a link's chunks stop loading by themselves once one fails", () => {
  // Each failed chunk ends `loadingMore`, which re-runs the effect at the same
  // offset: without the error guard it asked hundreds of times a second.
  const effect = source.match(/\/\/ Load more by itself[\s\S]*?\}, \[[^\]]*\]\);/)?.[0];
  assert.ok(effect, "the auto-load effect is found");
  assert.match(effect, /if \([^)]*\berror\b[^)]*\) return;/);
  assert.match(effect, /\}, \[[^\]]*\berror\b[^\]]*\]\);$/);
});

test("Ctrl+A and Cmd+A select the file, except in a text field", () => {
  const key = (init) => ({ key: "a", keyCode: 65, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null, ...init });
  assert.equal(isSelectAllKey(key({ ctrlKey: true })), true);
  assert.equal(isSelectAllKey(key({ metaKey: true })), true);
  assert.equal(isSelectAllKey(key({ ctrlKey: true, key: "\u0444" })), true, "a Russian layout");
  assert.equal(isSelectAllKey(key({})), false);
  assert.equal(isSelectAllKey(key({ ctrlKey: true, altKey: true })), false, "AltGr types");
  assert.equal(isSelectAllKey(key({ ctrlKey: true, shiftKey: true })), false);
  assert.equal(isSelectAllKey(key({ ctrlKey: true, key: "q", keyCode: 81 })), false);
  assert.equal(isSelectAllKey(key({ ctrlKey: true, target: { closest: () => ({}) } })), false, "the editor selects its own text");
});

test("a blank line of the plain source rows has text to copy", () => {
  const [, blank] = lightweightSourceRows(["a", "", "b"], undefined);
  assert.match(renderToStaticMarkup(blank), /file-source-line-content">\n<\/span>/);
});
