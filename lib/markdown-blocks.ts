// The fence lines normalizeDisplayMath() (lib/markdown.ts) reads, by the same rules.
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
// Only the first marker may be indented: a nested marker follows the spaces after
// the one before it, so a line of spaced markers ("*   *   *") backtracks linearly.
const LIST_ITEM_FENCE = /^( {0,3}(?:(?:[-+*]|\d{1,9}[.)]) {1,4})+)(`{3,}(?!.*`)|~{3,})/;
const LIST_ITEM = /^(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;
const HTML_TAG = /<[A-Za-z!/?]/;
const INLINE_CODE = /`[^`]*`/g;
// A link reference or footnote definition (`[guide]: https://…`, `[^1]: …`).
const DEFINITION = /^ {0,3}\[[^\]]+\]:/;

/**
 * Splits markdown before top-level blocks that cannot belong to the block
 * above, so a streaming message renders block by block: finished blocks keep
 * their parse and only the last one is parsed again as text arrives (one parse
 * of the whole reply per chunk made a long reply quadratic). The pieces join
 * back to the input.
 *
 * A split goes only after a blank line, before a line that starts at column 0
 * and is not a list item: never inside a code fence or a `$$` math block,
 * never inside a loose list or an indented continuation. Raw HTML may wrap
 * blank lines (`<details>`, an inline `<b>` left open), so nothing after the
 * first line with a tag outside inline code is split. A definition line
 * outside a fence (`[guide]: …`, `[^1]: …`) keeps the whole message one block,
 * since its references may sit in any other block. A rare miss only makes a
 * block larger or, at worst, renders one transiently apart while streaming:
 * the finished message is rendered whole.
 */
export function splitMarkdownBlocks(markdown: string): string[] {
  // While a reply is still inside its first fence, no line can split it.
  // Look for the marker before allocating an array of every line on each chunk.
  if (markdown.startsWith("```") || markdown.startsWith("~~~")) {
    const firstBreak = markdown.indexOf("\n");
    if (firstBreak === -1) return [markdown];
    const opening = markdown.slice(0, firstBreak).match(FENCE);
    if (opening && markdown.indexOf(opening[1], firstBreak + 1) === -1) return [markdown];
  }
  const lines = markdown.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: { marker: string; size: number; indent: number } | null = null;
  let inMath = false;
  let rawHtml = false;
  let afterBlank = false;

  for (const line of lines) {
    const blank = line.trim() === "";
    // A line indented less than a list item's text ends the item, and a fence in it.
    if (fence && !blank && !/^ *\t/.test(line) && line.search(/[^ ]/) < fence.indent) fence = null;
    if (afterBlank && !blank && !fence && !inMath && !rawHtml && current.length > 0
      && !/^[ \t]/.test(line) && !LIST_ITEM.test(line)) {
      blocks.push(current.join("\n") + "\n");
      current = [];
    }
    current.push(line);

    const listItemFence: RegExpMatchArray | null = fence ? null : line.match(LIST_ITEM_FENCE);
    const fenceLine: string = line.slice(listItemFence?.[1].length ?? fence?.indent ?? 0);
    const fenceMatch = fenceLine.match(FENCE);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const size = fenceMatch[1].length;
      if (!fence) fence = { marker, size, indent: listItemFence?.[1].length ?? 0 };
      else if (marker === fence.marker && size >= fence.size && /^[ \t]*\r?$/.test(fenceLine.slice(fenceMatch[0].length))) fence = null;
    } else if (!fence) {
      if (DEFINITION.test(line)) return [markdown];
      const prose = line.replace(INLINE_CODE, "");
      if (HTML_TAG.test(prose)) rawHtml = true;
      if ((prose.match(/\$\$/g)?.length ?? 0) % 2 === 1) inMath = !inMath;
    }
    afterBlank = blank;
  }
  blocks.push(current.join("\n"));
  return blocks;
}

const FENCE_OPEN = /^(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/;

/**
 * A streaming block that is one fenced code block and nothing else: its
 * language, code (as react-markdown would hand them to the `code` renderer,
 * with no trailing newline), and whether its closing fence line has arrived.
 * A fence still being written has no closing line yet (`closed: false`).
 * MarkdownBody renders such a block straight, so a long fence is not run
 * through the markdown parser again on every chunk. Anything else (an
 * indented fence, text after the closing line, a ```math fence, CR line
 * endings, an info string with escapes or entities the parser decodes) is
 * null and parsed as usual.
 */
export function parseFenceBlock(block: string): { lang: string; code: string; closed: boolean } | null {
  // The parser takes \r\n and \r as line endings, and decodes `\+` and
  // `&amp;` in the info string.
  if (block.includes("\r")) return null;
  const firstBreak = block.indexOf("\n");
  const open = (firstBreak === -1 ? block : block.slice(0, firstBreak)).match(FENCE_OPEN);
  if (!open || /[\\&]/.test(open[2])) return null;
  const lang = open[2].toLowerCase();
  // A math fence is display math (KaTeX, lib/markdown.ts), not code.
  if (lang === "math") return null;
  if (firstBreak === -1) return { lang, code: "", closed: false };
  const start = firstBreak + 1;
  // Match the preceding LF, not the following one: a shorter fence can be
  // immediately followed by the real closer. Keep any blank last code line.
  const closer = /\n {0,3}(`{3,}|~{3,})[ \t]*(?=\n|$)/g;
  closer.lastIndex = firstBreak;
  for (let match = closer.exec(block); match; match = closer.exec(block)) {
    if (!match[1].startsWith(open[1])) continue;
    if (block.slice(closer.lastIndex).trim()) return null;
    return { lang, code: block.slice(start, match.index), closed: true };
  }
  return { lang, code: block.slice(start, block.endsWith("\n") ? -1 : undefined), closed: false };
}
