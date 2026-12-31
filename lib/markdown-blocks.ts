import { parseFenceOpener, readFenceLine, type CodeFence } from "./code-fence";

const LIST_ITEM = /^(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;
const HTML_TAG = /<[A-Za-z!/?]/;
const INLINE_CODE = /`[^`]*`/g;
// A link reference or footnote definition (`[guide]: https://…`, `[^1]: …`).
const DEFINITION = /^ {0,3}\[[^\]]+\]:/;
const BLOCKQUOTE_PREFIX = /^(?: {0,3}>[ \t]?)+/;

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
  const lines = markdown.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: CodeFence | null = null;
  let inMath = false;
  let rawHtml = false;
  let afterBlank = false;

  for (const line of lines) {
    const blank = line.trim() === "";
    // The same fence rules as normalizeDisplayMath(): leaving the quote or the
    // list item around an unclosed fence ends it.
    const role = fence ? readFenceLine(line, fence) : "outside";
    if (role === "outside") fence = null;
    if (afterBlank && !blank && !fence && !inMath && !rawHtml && current.length > 0
      && !/^[ \t]/.test(line) && !LIST_ITEM.test(line)) {
      blocks.push(current.join("\n") + "\n");
      current = [];
    }
    current.push(line);

    if (role === "close") fence = null;
    else if (role === "outside") {
      fence = parseFenceOpener(line);
      if (!fence) {
        if (DEFINITION.test(line.replace(BLOCKQUOTE_PREFIX, ""))) return [markdown];
        const prose = line.replace(INLINE_CODE, "");
        if (HTML_TAG.test(prose)) rawHtml = true;
        if ((prose.match(/\$\$/g)?.length ?? 0) % 2 === 1) inMath = !inMath;
      }
    }
    afterBlank = blank;
  }
  blocks.push(current.join("\n"));
  return blocks;
}

// What a heading leaves in the text: an ATX opener, a setext underline, a raw tag.
const MAY_HOLD_HEADING = /#(?:[ \t\n#]|$)|\n[ \t>]*(?:=+|-+)[ \t]*(?=\n|$)|<h[1-3]/i;
// A block that opens with a word is a paragraph (or a setext heading), unless it is a table.
const STARTS_AS_PARAGRAPH = /^(?:\*\*|[`_*])?\p{L}/u;
const TABLE_DELIMITER = /[|:]-|-[|:]/;

/**
 * The part of a reply its outline is made of: every block that may hold a
 * heading, in a quote or a list too, and the blocks down to the first paragraph,
 * which stands in when there is none. The outline of the result is the outline
 * of the whole reply, each heading at the same place among them.
 */
export function outlineBlocks(markdown: string): string {
  // The parser ends a line at a lone \r as well.
  if (markdown.includes("\r")) return markdown;
  let paragraphSeen = false;
  return splitMarkdownBlocks(markdown).filter((block) => {
    const beforeParagraph = !paragraphSeen;
    paragraphSeen ||= STARTS_AS_PARAGRAPH.test(block) && !TABLE_DELIMITER.test(block);
    return beforeParagraph || (MAY_HOLD_HEADING.test(block) && !parseFenceBlock(block));
  }).join("");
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
  const lines = block.split("\n");
  const open = lines[0].match(FENCE_OPEN);
  if (!open || /[\\&]/.test(open[2])) return null;
  const marker = open[1][0];
  const size = open[1].length;
  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const fence = lines[i].match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
    if (fence && fence[1][0] === marker && fence[1].length >= size) { close = i; break; }
  }
  if (close !== -1 && lines.slice(close + 1).some((line) => line.trim() !== "")) return null;
  const lang = open[2].toLowerCase();
  // A math fence is display math (KaTeX, lib/markdown.ts), not code.
  if (lang === "math") return null;
  // A closed fence's code is every line up to the closing one, a blank last
  // line included; an open fence's ends before the block's final line break.
  const closed = close !== -1;
  const end = closed ? close : lines.length > 1 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
  return { lang, code: lines.slice(1, end).join("\n"), closed };
}
