import type { CSSProperties } from "react";
import { isDelimitedTablePath } from "./delimited-table";
import type { FileLineRange } from "./file-links";
import { HTML_PREVIEW_MAX_BYTES } from "./file-types";
import type { FileViewerDisplayMode } from "./file-viewer-state";

// What the text file viewer (components/FileViewer.tsx) shows for a loaded
// file, and the line boxes its source and diff views share: plain data, so the
// rules are testable without mounting the file-fetching component.

export const SOURCE_HIGHLIGHT_MAX_LINES = 1_000;
// Prism's cost follows the characters, not the lines: 100 KB of minified JS or
// JSON on one line held the page for 265-330 ms on a desktop, a 256 KB chunk
// for 0.65-1.3 s. A 1,000-line source file is usually 30-50 KB.
export const SOURCE_HIGHLIGHT_MAX_CHARS = 100_000;

export const FILE_CODE_STYLE: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 13,
  lineHeight: 1.6,
};

// `lineHeight` is FILE_CODE_STYLE's 13px * 1.6, so both columns share one line
// box; a code-font change must move it with fontSize.
export const FILE_LINE_NUMBER_STYLE: CSSProperties = {
  width: 48,
  minWidth: 48,
  padding: "0 10px",
  textAlign: "right",
  color: "var(--text-dim)",
  background: "var(--bg-panel)",
  borderRight: "1px solid var(--border)",
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 11,
  fontStyle: "normal",
  fontVariantNumeric: "tabular-nums",
  lineHeight: "20.8px",
  userSelect: "none",
  flexShrink: 0,
  verticalAlign: "top",
};

// The gutter stays put while a wide line scrolls sideways: `position: sticky`
// against the viewer's own scrolling box (`.file-viewer-content`; the
// highlighted <pre> sets `overflow: visible`, so it is the nearest scroller in
// every view). It has room to travel because every row spans the widest line
// (the <pre> or wrapper is `width: max-content` and a row is `min-width:
// 100%`), so no line's number scrolls away behind its text.
// The browser repositions every sticky number on each scroll, vertical too, so
// only views of at most SOURCE_HIGHLIGHT_MAX_LINES rows pin it: the Source view
// (plain past SOURCE_HIGHLIGHT_MAX_CHARS) and a diff that short. Pinned, a
// 24,000-line log in the plain fallback scrolled with 50-67 ms frames; it and
// longer diffs keep the plain gutter.
export const FILE_PINNED_LINE_NUMBER_STYLE: CSSProperties = {
  ...FILE_LINE_NUMBER_STYLE,
  position: "sticky",
  left: 0,
  zIndex: 1,
};

// Two columns where each still holds about 25 characters of code beside its
// gutter: the panel's default width on a desktop (42% of the window, at least
// 360px) has them, a phone's full-screen panel and one dragged narrow do not.
// Narrower, a split view wraps nearly every line of each column.
export const SPLIT_DIFF_MIN_WIDTH = 520;

/** The class of a source row: a row among the lines a link pointed at is marked. */
export function sourceLineClassName(lineNumber: number, targetLines: FileLineRange | undefined): string {
  return targetLines && lineNumber >= targetLines.start && lineNumber <= targetLines.end
    ? "file-source-line is-link-target"
    : "file-source-line";
}

/** What `/api/files ?type=read` answered, as far as the views go. */
export interface SourceFileData {
  content: string;
  language: string;
  size: number;
  truncated: boolean;
  binary?: boolean;
}

/** Whether the file has a Preview mode. */
export function fileHasPreview(
  data: SourceFileData | null | undefined,
  isHtml: boolean,
  isMarkdown: boolean,
  isDelimitedTable: boolean,
): boolean {
  // A table shows a loaded prefix too, without its cut last record; an HTML
  // preview fetches the whole file up to HTML_PREVIEW_MAX_BYTES.
  const hasPreview = isDelimitedTable || (isHtml
    ? !!data && (!data.truncated || data.size <= HTML_PREVIEW_MAX_BYTES)
    : isMarkdown && !data?.truncated);
  return hasPreview;
}

/**
 * The file's kind and the view it is shown in. A binary file has no Preview,
 * whatever its extension (#1401); a deleted file shows its diff. Past
 * SOURCE_HIGHLIGHT_MAX_LINES lines or SOURCE_HIGHLIGHT_MAX_CHARS characters the
 * source view is plain rows (`useLightweightSource`), unless the diff or a
 * preview is on screen instead.
 */
export function fileSourceView({ data, filePath, displayMode, hasGitDiff, isDeletedDiff, lineCount }: {
  data: SourceFileData | null | undefined;
  filePath: string;
  displayMode: FileViewerDisplayMode;
  hasGitDiff: boolean;
  isDeletedDiff: boolean;
  lineCount: number;
}) {
  const isBinary = data?.binary === true;
  const isDelimitedTable = !isBinary && isDelimitedTablePath(filePath);
  const language = data?.language ?? "text";
  const isHtml = !isBinary && language === "html";
  const isMarkdown = !isBinary && language === "markdown";
  const hasPreview = fileHasPreview(data, isHtml, isMarkdown, isDelimitedTable);
  const effectiveDisplayMode = isDeletedDiff ? "diff" : displayMode;
  const useLightweightSource = (lineCount > SOURCE_HIGHLIGHT_MAX_LINES || (data?.content.length ?? 0) > SOURCE_HIGHLIGHT_MAX_CHARS)
    && !(effectiveDisplayMode === "diff" && hasGitDiff)
    && !(effectiveDisplayMode === "preview" && hasPreview);
  return { isBinary, isDelimitedTable, language, isHtml, isMarkdown, hasPreview, effectiveDisplayMode, useLightweightSource };
}

/**
 * Ctrl+A or Cmd+A outside a text field, whose own text it selects. The browser
 * goes by `keyCode`, which is also right on a layout with no Latin A (Russian).
 */
export function isSelectAllKey(event: {
  key: string;
  keyCode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
}): boolean {
  if (event.key.toLowerCase() !== "a" && event.keyCode !== 65) return false;
  if (event.ctrlKey === event.metaKey || event.altKey || event.shiftKey) return false;
  const target = event.target as { closest?: (selector: string) => unknown } | null;
  return !target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
}
