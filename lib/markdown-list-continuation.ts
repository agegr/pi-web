export interface TextareaEdit {
  start: number;
  end: number;
  text: string;
  /** Where typing continues, even when the replacement includes later numbers. */
  caret: number;
}

interface ListItemPrefix {
  indent: string;
  marker: string;
  number: string | null;
  delimiter: string;
  spacing: string;
  task: boolean;
  length: number;
}

const BULLET_ITEM = /^([ \t]*)([-*+])([ \t]+)(\[[ xX]\](?:[ \t]+|$))?/;
const ORDERED_ITEM = /^([ \t]*)(\d{1,9})([.)])([ \t]+)(\[[ xX]\](?:[ \t]+|$))?/;
// "1、" is the usual way to number lines in Chinese text and is often typed without a space.
// Short numbers keep enumerations such as "2020、2021年" out of the list.
const CJK_ORDERED_ITEM = /^([ \t]*)(\d{1,3})(、)([ \t]*)/;
const THEMATIC_BREAK = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const CODE_FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;

function parseListItemPrefix(line: string): ListItemPrefix | null {
  if (THEMATIC_BREAK.test(line)) return null;
  const bullet = BULLET_ITEM.exec(line);
  if (bullet) {
    return {
      indent: bullet[1],
      marker: bullet[2],
      number: null,
      delimiter: "",
      spacing: bullet[3],
      task: bullet[4] !== undefined,
      length: bullet[0].length,
    };
  }
  const ordered = ORDERED_ITEM.exec(line) ?? CJK_ORDERED_ITEM.exec(line);
  if (!ordered) return null;
  return {
    indent: ordered[1],
    marker: "",
    number: ordered[2],
    delimiter: ordered[3],
    spacing: ordered[4],
    task: ordered[5] !== undefined,
    length: ordered[0].length,
  };
}

function isInsideFencedCode(textBeforeLine: string): boolean {
  let openFence: string | null = null;
  for (const line of textBeforeLine.split("\n")) {
    const fence = CODE_FENCE.exec(line)?.[1];
    if (!fence) continue;
    if (openFence === null) {
      openFence = fence;
    } else if (fence[0] === openFence[0] && fence.length >= openFence.length && line.trim() === fence) {
      openFence = null;
    }
  }
  return openFence !== null;
}

function nextListItemPrefix(item: ListItemPrefix): string {
  const marker = item.number === null
    ? item.marker
    : `${String(Number(item.number) + 1).padStart(item.number.length, "0")}${item.delimiter}`;
  return `${item.indent}${marker}${item.spacing}${item.task ? "[ ] " : ""}`;
}

function endOfLine(value: string, start: number): number {
  const newline = value.indexOf("\n", start);
  return newline === -1 ? value.length : newline;
}

// Follow the original sequence, stopping at a deliberate jump or a different
// list. Extend one undoable edit only through the last digit that changes.
function shiftSiblings(
  value: string, lineEnd: number, item: ListItemPrefix, edit: TextareaEdit, delta: number,
): TextareaEdit {
  if (item.number === null) return edit;
  let expected = Number(item.number) + 1;
  let { text, end } = edit;
  while (lineEnd < value.length) {
    const start = lineEnd + 1;
    lineEnd = endOfLine(value, start);
    const next = parseListItemPrefix(value.slice(start, lineEnd));
    if (!next || !next.indent.startsWith(item.indent)) break;
    if (next.indent !== item.indent) continue; // A nested list keeps its own numbers.
    if (next.delimiter !== item.delimiter || next.number === null || Number(next.number) !== expected) break;
    const digits = start + next.indent.length;
    const width = next.number.startsWith("0") ? next.number.length : item.number.length;
    text += value.slice(end, digits) + String(expected + delta).padStart(width, "0");
    end = digits + next.number.length;
    expected++;
  }
  return { ...edit, end, text };
}

/**
 * Returns the edit a line break should make in a Markdown list item: start the
 * next item, or clear an empty item so the list ends. Following numbers that
 * were consecutive shift with it, so inserting a step never repeats a number
 * and clearing the step again gives it back. Returns null when the line break
 * should be inserted unchanged.
 */
export function getMarkdownListContinuation(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): TextareaEdit | null {
  if (selectionStart !== selectionEnd) return null;
  const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
  const lineEnd = endOfLine(value, selectionStart);
  const line = value.slice(lineStart, lineEnd);
  const item = parseListItemPrefix(line);
  if (!item || selectionStart - lineStart < item.length) return null;
  if (isInsideFencedCode(value.slice(0, lineStart))) return null;
  if (line.slice(item.length).trim() === "") {
    return shiftSiblings(value, lineEnd, item, { start: lineStart, end: lineEnd, text: "", caret: lineStart }, -1);
  }
  const text = `\n${nextListItemPrefix(item)}`;
  return shiftSiblings(value, lineEnd, item, {
    start: selectionStart, end: selectionStart, text, caret: selectionStart + text.length,
  }, 1);
}
