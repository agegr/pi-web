import { parseFenceOpener, readFenceLine, type CodeFence } from "./code-fence";

export interface TextareaEdit {
  start: number;
  end: number;
  text: string;
  /** Where typing continues, even when the replacement includes later numbers. */
  caret: number;
}

/**
 * A Tab edit, with the selection it leaves in the edited value. Not a
 * TextareaEdit: an indent carries a selection, not the one caret the line-break
 * edit needs.
 */
export interface TextareaIndentEdit {
  start: number;
  end: number;
  text: string;
  selectionStart: number;
  selectionEnd: number;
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

function leadingColumns(line: string): number {
  let columns = 0;
  for (const char of line) {
    if (char === " ") columns++;
    else if (char === "\t") columns += 4 - (columns % 4);
    else break;
  }
  return columns;
}

// Whether each line of a document lies inside an open fenced code block. A
// fence may open in a list item or a quote (`lib/code-fence.ts`, as the chat
// renders it) and ends where that item or quote does; an opening line such as
// `1. ```sh` is still its list item for the siblings below the fence.
function fencedCodeLines(lines: string[]): boolean[] {
  const inside: boolean[] = [];
  // Content columns of the list items a line can still belong to.
  const items: number[] = [];
  let fence: CodeFence | null = null;
  for (const line of lines) {
    if (fence) {
      const role = readFenceLine(line, fence);
      if (role === "close") fence = null;
      if (role !== "outside") {
        inside.push(true);
        continue;
      }
      fence = null;
    }
    const blank = line.trim() === "";
    const column = leadingColumns(line);
    while (!blank && items.length > 0 && items[items.length - 1] > column) items.pop();
    const itemColumn = items.at(-1) ?? 0;
    const opened = blank ? null : parseFenceOpener(" ".repeat(column - itemColumn) + line.trimStart());
    if (opened) fence = itemColumn ? { ...opened, containers: [itemColumn, ...opened.containers] } : opened;
    inside.push(false);
    const item = parseListItemPrefix(line);
    if (item && item.delimiter !== "、") items.push(column + markerWidth(item));
  }
  return inside;
}

function opensListFence(line: string, item: ListItemPrefix): boolean {
  return parseFenceOpener(line.slice(item.indent.length)) !== null;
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
    const width = next.number.startsWith("0") ? next.number.length : 1;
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
  if (opensListFence(line, item) || fencedCodeLines(value.slice(0, lineEnd).split("\n")).at(-1)) return null;
  if (line.slice(item.length).trim() === "") {
    return shiftSiblings(value, lineEnd, item, { start: lineStart, end: lineEnd, text: "", caret: lineStart }, -1);
  }
  const text = `\n${nextListItemPrefix(item)}`;
  return shiftSiblings(value, lineEnd, item, {
    start: selectionStart, end: selectionStart, text, caret: selectionStart + text.length,
  }, 1);
}

// Columns an item's marker takes before its text starts: the content column a
// nested list has to reach.
function markerWidth(item: ListItemPrefix): number {
  return item.marker.length
    + (item.number ? item.number.length + item.delimiter.length : 0)
    + item.spacing.length;
}

// The item a block nests under: the closest list item above it at its own level.
// Items nested deeper belong to a sibling's subtree, and prose ends the list, so
// above that the block indents by its own marker.
function nestingParent(
  lines: string[],
  blockFirst: number,
  first: ListItemPrefix,
  inCode: boolean[],
): ListItemPrefix | null {
  for (let i = blockFirst - 1; i >= 0; i--) {
    if (inCode[i]) continue;
    if (lines[i].trim() === "") continue;
    const candidate = parseListItemPrefix(lines[i]);
    if (!candidate) return null;
    if (candidate.indent.length <= first.indent.length) return candidate;
  }
  return null;
}

// Zero padding follows the number the user wrote: "09." counts on as "10.", and
// "05." renumbered to 1 reads "01."; "11." renumbered to 1 reads "1.".
function formatListItemNumber(number: number, written: string): string {
  return String(number).padStart(written.startsWith("0") ? written.length : 1, "0");
}

// The item a run at this indentation ends with, at or above line `from`: deeper
// items belong to its subtree; prose or a shallower item ends the search (null).
function runEndAt(lines: string[], from: number, indent: number, inCode: boolean[]): ListItemPrefix | null {
  for (let i = from; i >= 0; i--) {
    if (inCode[i] || lines[i].trim() === "") continue;
    const item = parseListItemPrefix(lines[i]);
    if (!item || item.indent.length < indent) return null;
    if (item.indent.length === indent) return item;
  }
  return null;
}

// Where an item moves back out to: the indentation of the closest item above it
// that is indented less, or the margin when there is none. Null when the item is
// already at the margin.
function outdentIndent(
  lines: string[],
  index: number,
  item: ListItemPrefix,
  inCode: boolean[],
): string | null {
  if (!item.indent) return null;
  for (let i = index - 1; i >= 0; i--) {
    if (inCode[i]) continue;
    const ancestor = parseListItemPrefix(lines[i]);
    if (ancestor && ancestor.indent.length < item.indent.length) return ancestor.indent;
  }
  return "";
}

// The number an ordered item takes when it moves back out: one past its closest
// sibling above. A bullet there starts a new list and prose ends the old one, so
// both restart the numbering.
function continuingNumber(
  lines: string[],
  index: number,
  indent: number,
  inCode: boolean[],
): number {
  for (let i = index - 1; i >= 0; i--) {
    if (inCode[i]) continue;
    if (lines[i].trim() === "") continue;
    const item = parseListItemPrefix(lines[i]);
    if (!item || item.indent.length < indent) return 1;
    if (item.indent.length > indent) continue;
    return item.number === null ? 1 : Number(item.number) + 1;
  }
  return 1;
}

/**
 * Returns the edit Tab and Shift+Tab should make on the Markdown list items the
 * selection touches: "indent" nests them one level deeper and numbers the nested
 * list from 1, "outdent" moves them back under the item above and counts on from
 * the list there. Every line the selection touches must be a list item, so
 * anywhere else the key keeps its native focus move (null).
 */
export function getMarkdownListIndentEdit(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  direction: "indent" | "outdent",
): TextareaIndentEdit | null {
  const blockStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
  const lastLineStart = value.lastIndexOf("\n", selectionEnd - 1) + 1;
  const lineBreak = value.indexOf("\n", selectionEnd);
  // A selection that ends at the start of a line does not touch that line.
  let blockEnd = lineBreak === -1 ? value.length : lineBreak;
  if (selectionEnd > selectionStart && lastLineStart === selectionEnd) blockEnd = selectionEnd - 1;

  const blockLines = value.slice(blockStart, blockEnd).split("\n");
  const items = blockLines.map(parseListItemPrefix);
  const first = items[0];
  if (!first) return null;
  const lines = value.split("\n");
  const inCode = fencedCodeLines(lines);
  const blockFirst = value.slice(0, blockStart).split("\n").length - 1;
  if (blockLines.some((line, index) => inCode[blockFirst + index] || (items[index] !== null && opensListFence(line, items[index])))) return null;
  for (let i = 1; i < blockLines.length; i++) {
    if (blockLines[i].trim() !== "" && !items[i]) return null;
  }

  const parent = nestingParent(lines, blockFirst, first, inCode);
  const width = Math.max(markerWidth(parent ?? first), 2);
  const tabbed = (line: string): boolean => /^[ \t]*\t/.test(line);
  const unit = (parent !== null && tabbed(parent.indent)) || blockLines.some(tabbed)
    ? "\t"
    : " ".repeat(width);
  const indents: (string | null)[] = [];
  const numbers: (number | null)[] = [];
  let level = first.indent;
  let movedFrom: string | null = null;
  let counter = 0;
  let previousNumber = 0;
  let edited = false;
  for (let i = 0; i < blockLines.length; i++) {
    const item = items[i];
    if (!item) {
      indents.push(null);
      numbers.push(null);
      counter = 0;
      continue;
    }
    // Move descendants by the same amount as their selected parent. Their
    // markers belong to another list and never advance or reset this counter.
    if (movedFrom !== null && item.indent.length > movedFrom.length) {
      indents.push(direction === "indent" ? item.indent + unit : level + item.indent.slice(movedFrom.length));
      numbers.push(null);
      continue;
    }
    const indent = direction === "indent"
      ? item.indent + unit
      : outdentIndent(lines, blockFirst + i, item, inCode);
    indents.push(indent);
    if (indent !== null) edited = true;
    movedFrom = indent === null ? null : item.indent;

    // Count siblings at the level they leave on Tab or join on Shift+Tab.
    const itemLevel = direction === "indent" ? item.indent : (indent ?? item.indent);
    if (itemLevel.length < level.length) counter = 0;
    level = itemLevel;
    if (item.number === null) {
      // A bullet breaks the run: an ordered list after it starts at 1 again.
      numbers.push(null);
      counter = 0;
      continue;
    }
    if (direction === "indent") {
      // Renumber the run from 1 while preserving the gaps between its numbers. A
      // number below the one before it starts another list.
      if (counter === 0 || Number(item.number) < previousNumber) {
        counter = 1;
      } else {
        counter += Number(item.number) - previousNumber;
      }
      previousNumber = Number(item.number);
    } else if (indent === null) {
      // The item stays put, but the run after it counts on from its number.
      counter = Number(item.number);
    } else {
      counter = counter === 0
        ? continuingNumber(lines, blockFirst + i, indent.length, inCode)
        : counter + 1;
    }
    numbers.push(counter);
  }
  if (!edited) return null;

  const rewritten = blockLines.map((line, i) => {
    const item = items[i];
    if (!item) return line;
    const indent = indents[i] ?? item.indent;
    const number = numbers[i];
    if (number === null || item.number === null) return `${indent}${line.slice(item.indent.length)}`;
    const renumbered = formatListItemNumber(number, item.number);
    return `${indent}${renumbered}${line.slice(item.indent.length + item.number.length)}`;
  });
  const text = rewritten.join("\n");

  // Map the selection onto the rewritten block, so the same lines stay selected.
  const lineOffsets = (block: string[]): number[] => {
    const offsets: number[] = [];
    let offset = blockStart;
    for (const line of block) {
      offsets.push(offset);
      offset += line.length + 1;
    }
    return offsets;
  };
  const oldOffsets = lineOffsets(blockLines);
  const newOffsets = lineOffsets(rewritten);
  const indentShifts = blockLines.map((_, i) => {
    const item = items[i];
    return item ? (indents[i] ?? item.indent).length - item.indent.length : 0;
  });
  const numberShifts = blockLines.map((_, i) => {
    const item = items[i];
    const number = numbers[i];
    if (!item || item.number === null || number === null) return 0;
    return formatListItemNumber(number, item.number).length - item.number.length;
  });
  const contentStarts = blockLines.map((_, i) => items[i]?.length ?? 0);
  const map = (position: number): number => {
    if (position >= blockEnd) return blockStart + text.length;
    let index = blockLines.length - 1;
    while (index > 0 && position < oldOffsets[index]) index--;
    const column = position - oldOffsets[index];
    // A renumbered marker can change width; only the text after it moves with it.
    const shift = indentShifts[index] + (column >= contentStarts[index] ? numberShifts[index] : 0);
    return newOffsets[index] + Math.max(column + shift, 0);
  };

  // The numbers after the block shift with it, as a line break shifts them: the
  // run the items left when they nest, or the one they joined when they move back
  // out, counts on from its new last number.
  let edit: TextareaEdit = { start: blockStart, end: blockEnd, text, caret: blockStart };
  const blockLast = blockFirst + blockLines.length - 1;
  const before = runEndAt(lines, blockLast, level.length, inCode);
  if (before?.number) {
    const after = runEndAt([...lines.slice(0, blockFirst), ...rewritten], blockLast, level.length, inCode);
    const newLast = after === null ? 0 : after.number !== null && after.delimiter === before.delimiter ? Number(after.number) : null;
    if (newLast !== null && newLast !== Number(before.number)) {
      edit = shiftSiblings(value, blockEnd, before, edit, newLast - Number(before.number));
    }
  }

  return {
    start: edit.start,
    end: edit.end,
    text: edit.text,
    selectionStart: map(selectionStart),
    selectionEnd: map(selectionEnd),
  };
}
