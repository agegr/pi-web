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
    if (start < edit.end) {
      // Another whole sibling in the deletion, not a number to rewrite.
      delta--;
    } else {
      const digits = start + next.indent.length;
      const width = next.number.startsWith("0") ? next.number.length : item.number.length;
      text += value.slice(end, digits) + String(expected + delta).padStart(width, "0");
      end = digits + next.number.length;
    }
    expected++;
  }
  return { ...edit, end, text };
}

function deleteItems(value: string, start: number, end: number): TextareaEdit | null {
  // Select whole lines, with the separator on either side or neither. Taking
  // both separators joins the surrounding lines and is a normal text edit.
  const leadingBreak = value[start] === "\n";
  const trailingBreak = value[end - 1] === "\n";
  if (leadingBreak && trailingBreak) return null;
  if (!leadingBreak && start > 0 && value[start - 1] !== "\n") return null;
  if (!trailingBreak && value[end] !== "\n") return null;
  const lineStart = leadingBreak ? start + 1 : start;
  const lineEnd = endOfLine(value, lineStart);
  const item = parseListItemPrefix(value.slice(lineStart, lineEnd));
  if (!item || item.number === null || isInsideFencedCode(value.slice(0, lineStart))) return null;
  const edit = shiftSiblings(value, lineEnd, item, { start, end, text: "", caret: start }, -1);
  return edit.end > end ? edit : null;
}

/** Only take over a native deletion when it also changes later numbers. */
export function getMarkdownListEdit(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  inputType: string,
): TextareaEdit | null {
  const backspace = inputType === "deleteContentBackward";
  if (selectionStart !== selectionEnd) {
    if (backspace || inputType === "deleteContentForward" || inputType === "deleteByCut") {
      return deleteItems(value, selectionStart, selectionEnd);
    }
    return null;
  }
  if (inputType !== "insertLineBreak" && !(backspace && value[selectionStart] === "\n")) return null;
  const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
  const lineEnd = endOfLine(value, selectionStart);
  const line = value.slice(lineStart, lineEnd);
  const item = parseListItemPrefix(line);
  if (!item || selectionStart - lineStart < item.length) return null;
  const empty = line.slice(item.length).trim() === "";
  if (backspace && !empty) return null;
  if (isInsideFencedCode(value.slice(0, lineStart))) return null;
  if (empty) {
    // Enter ends the list on a blank line. Backspace on a newly inserted
    // empty step removes that line as well, returning to the previous step.
    const start = backspace && lineStart > 0 ? lineStart - 1 : lineStart;
    const end = backspace && lineStart === 0 ? lineEnd + 1 : lineEnd;
    const edit = shiftSiblings(value, lineEnd, item, { start, end, text: "", caret: start }, -1);
    return backspace && edit.end === end ? null : edit;
  }
  const text = `\n${nextListItemPrefix(item)}`;
  return shiftSiblings(value, lineEnd, item, {
    start: selectionStart, end: selectionStart, text, caret: selectionStart + text.length,
  }, 1);
}
