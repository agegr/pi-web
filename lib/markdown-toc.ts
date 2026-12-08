export interface MarkdownTocItem {
  /** Heading level 1..6. */
  level: number;
  /** Depth relative to the shallowest heading in the document (0..5). */
  indent: number;
  /** Visible heading text. */
  text: string;
  /** Value of `data-heading-anchor` set by `markdownHeadingAnchors`. */
  anchor: string;
  /** Index among rendered `[data-heading-anchor]` headings in document order. */
  index: number;
}

export const MARKDOWN_TOC_HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";

interface TextNodeLike {
  nodeType: number;
  nodeValue?: string | null;
  childNodes?: ArrayLike<TextNodeLike>;
  classList?: { contains(token: string): boolean };
  getAttribute?(name: string): string | null;
}

export interface HeadingElementLike extends TextNodeLike {
  tagName: string;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { top: number };
}

export interface TocPreviewContainerLike {
  querySelectorAll(selector: string): ArrayLike<HeadingElementLike>;
  querySelector?(selector: string): HeadingElementLike | null;
}

export interface TocScrollContainerLike {
  scrollTop: number;
  getBoundingClientRect(): { top: number };
}

function isKatexMathml(node: TextNodeLike): boolean {
  if (node.classList?.contains("katex-mathml")) return true;
  const classAttr = node.getAttribute?.("class");
  return typeof classAttr === "string" && classAttr.split(/\s+/).includes("katex-mathml");
}

/**
 * Visible text inside a rendered heading element. Skips `.katex-mathml` so
 * KaTeX formulas are not read twice (rendered glyphs + hidden MathML/LaTeX).
 */
export function extractVisibleHeadingText(node: TextNodeLike): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  if (node.nodeType === 1 && isKatexMathml(node)) return "";
  const children = node.childNodes;
  if (!children) return "";
  let out = "";
  for (let i = 0; i < children.length; i++) {
    out += extractVisibleHeadingText(children[i]);
  }
  return out;
}

/**
 * Collects headings rendered by `markdownPreviewRehypePlugins` in document
 * order, normalizing indentation so a document starting at `##` does not waste
 * leading indent on missing `<h1>`s.
 */
export function collectMarkdownTocHeadings(container: TocPreviewContainerLike | null): MarkdownTocItem[] {
  if (!container) return [];
  const elements = container.querySelectorAll(MARKDOWN_TOC_HEADING_SELECTOR);
  const raw: Array<{ level: number; text: string; anchor: string; index: number }> = [];
  let minLevel = 6;

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    const level = Number(el.tagName.slice(1));
    if (!Number.isInteger(level) || level < 1 || level > 6) continue;
    const text = extractVisibleHeadingText(el).replace(/\s+/g, " ").trim();
    if (!text) continue;
    const anchor = el.getAttribute("data-heading-anchor") ?? "";
    if (level < minLevel) minLevel = level;
    raw.push({ level, text, anchor, index: i });
  }

  return raw.map((item) => ({
    ...item,
    indent: item.level - minLevel,
  }));
}

/** Filters headings by whitespace-separated case-insensitive terms. */
export function filterMarkdownTocHeadings(
  items: readonly MarkdownTocItem[],
  query: string,
): MarkdownTocItem[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...items];
  return items.filter((item) => {
    const lower = item.text.toLowerCase();
    return terms.every((term) => lower.includes(term));
  });
}

/**
 * Returns the DOM index of the section currently at or above the top of
 * `scrollContainer` (within `topThreshold` px), or `null` when before the first
 * heading or when no headings exist.
 */
export function findActiveTocIndex(
  previewContainer: TocPreviewContainerLike | null,
  scrollContainer: TocScrollContainerLike | null,
  topThreshold = 40,
): number | null {
  if (!previewContainer || !scrollContainer) return null;
  const elements = previewContainer.querySelectorAll(MARKDOWN_TOC_HEADING_SELECTOR);
  if (elements.length === 0) return null;
  const boxTop = scrollContainer.getBoundingClientRect().top;
  let active: number | null = null;

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!extractVisibleHeadingText(el).trim()) continue;
    if (el.getBoundingClientRect().top - boxTop <= topThreshold) {
      active = i;
    }
  }
  return active;
}

/**
 * Scrolls `scrollContainer` directly to the chosen heading rather than calling
 * `scrollIntoView()`, which can also scroll `overflow: hidden` ancestors.
 */
export function scrollToMarkdownHeading(
  scrollContainer: TocScrollContainerLike,
  previewContainer: TocPreviewContainerLike,
  item: Pick<MarkdownTocItem, "index" | "anchor">,
  topOffset = 12,
): boolean {
  const elements = previewContainer.querySelectorAll(MARKDOWN_TOC_HEADING_SELECTOR);
  const byIndex = elements[item.index];
  let target: HeadingElementLike | null =
    byIndex && (!item.anchor || (byIndex.getAttribute("data-heading-anchor") ?? "") === item.anchor)
      ? byIndex
      : null;

  if (!target && item.anchor && previewContainer.querySelector) {
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(item.anchor)
      : item.anchor.replace(/["\\]/g, "\\$&");
    target = previewContainer.querySelector(`[data-heading-anchor="${escaped}"]`);
  }

  if (!target) return false;
  const boxTop = scrollContainer.getBoundingClientRect().top;
  const top = target.getBoundingClientRect().top - boxTop + scrollContainer.scrollTop;
  scrollContainer.scrollTop = Math.max(0, top - topOffset);
  return true;
}
