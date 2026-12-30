// Which lines of a Markdown text are inside a code fence, in quotes and list items too. Kept apart
// from ./markdown, which loads the renderer: the server and the sidebar read these as well.

// A line that opens a code fence, or closes one. A backtick fence has no backtick
// after its marker: "```npm test``` runs it" starts with a code span.
const codeFencePattern = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
// One container step on a fence opening line: a blockquote marker (`> `) or a
// list marker (`- `, `1. `). Consuming one step at a time keeps a line of spaced
// markers ("*   *   *") linear and supports interleaved containers like `- > ~~~`.
const blockquoteStepPattern = /^ {0,3}>[ \t]?/;
const listMarkerStepPattern = /^( {0,3}(?:[-+*]|\d{1,9}[.)]))( +)/;

type FenceContainer = "quote" | number;

/** An open code fence, and the quotes and list items around it from the outside in. */
export interface CodeFence {
  marker: string;
  size: number;
  containers: FenceContainer[];
}

/** Whether a line is indented less than a list item's text, which ends the item and a fence in it. */
function leavesListItem(line: string, indent: number): boolean {
  return line.trim() !== "" && !/^ *\t/.test(line) && line.search(/[^ ]/) < indent;
}

/** Strip `indent` leading columns of a list-item continuation line (expanding tabs to 4-column stops). */
function stripListItemIndent(line: string, indent: number): string {
  let cursor = 0;
  let columns = 0;
  while (cursor < line.length && columns < indent) {
    const char = line[cursor];
    if (char === " ") {
      columns++;
      cursor++;
    } else if (char === "\t") {
      columns += 4 - (columns % 4);
      cursor++;
    } else {
      break;
    }
  }
  return `${" ".repeat(Math.max(0, columns - indent))}${line.slice(cursor)}`;
}

/** Parse a fenced code opener, recording any enclosing blockquote and list containers in order. */
export function parseFenceOpener(line: string): CodeFence | null {
  let rest = line;
  const containers: FenceContainer[] = [];

  for (;;) {
    const quoteMatch = rest.match(blockquoteStepPattern);
    if (quoteMatch) {
      containers.push("quote");
      rest = rest.slice(quoteMatch[0].length);
      continue;
    }
    const listMatch = rest.match(listMarkerStepPattern);
    if (listMatch && listMatch[2].length <= 4) {
      containers.push(listMatch[0].length);
      rest = rest.slice(listMatch[0].length);
      continue;
    }
    break;
  }

  const fenceMatch = rest.match(codeFencePattern);
  if (!fenceMatch) return null;
  return { marker: fenceMatch[1][0], size: fenceMatch[1].length, containers };
}

/**
 * Strip the active fence's exact container prefixes from a continuation line.
 * Returns `null` when the line leaves an enclosing blockquote or list item.
 */
function stripFenceContainers(line: string, containers: FenceContainer[]): string | null {
  let rest = line;
  for (const container of containers) {
    if (container === "quote") {
      const quoteMatch = rest.match(blockquoteStepPattern);
      if (!quoteMatch) return null;
      rest = rest.slice(quoteMatch[0].length);
    } else if (rest.trim() !== "") {
      if (leavesListItem(rest, container)) return null;
      rest = stripListItemIndent(rest, container);
    }
  }
  return rest;
}

/**
 * What a line does to the open fence: it leaves the fence's quote or list item,
 * closes it, or is code in it. splitMarkdownBlocks() keeps the \r of a CRLF line.
 */
export function readFenceLine(line: string, fence: CodeFence): "outside" | "close" | "code" {
  const inner = stripFenceContainers(line, fence.containers);
  if (inner === null) return "outside";
  const close = inner.match(codeFencePattern);
  return close && close[1][0] === fence.marker && close[1].length >= fence.size
    && /^[ \t]*\r?$/.test(inner.slice(close[0].length)) ? "close" : "code";
}
