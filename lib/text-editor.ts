/**
 * The file viewer's textarea editor (ADR 0009), the parts that need no DOM:
 * the text it starts from and what Tab and Shift+Tab do.
 */

/**
 * The text the editor starts from: the file as the viewer decoded it, without
 * a BOM and with LF line breaks, which is what a textarea's value holds. The
 * save writes the BOM and the line breaks back from the file on disk.
 */
export function editableText(content: string): string {
  return content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

/**
 * The indent Tab inserts: a tab when the file's lines indent with tabs more
 * than with spaces, otherwise its narrowest run of two or more leading spaces
 * (a single space is usually alignment, such as ` * ` in a block comment),
 * and two spaces when it has none.
 */
export function detectIndentUnit(text: string): string {
  let tabLines = 0;
  let spaceLines = 0;
  let narrowest = Infinity;
  for (const line of text.split("\n")) {
    if (line.startsWith("\t")) {
      tabLines++;
      continue;
    }
    const spaces = line.length - line.trimStart().length;
    if (spaces === 0 || spaces === line.length) continue;
    const run = line.match(/^ +/)?.[0].length ?? 0;
    if (run === 0) continue;
    spaceLines++;
    if (run >= 2) narrowest = Math.min(narrowest, run);
  }
  if (tabLines > spaceLines) return "\t";
  return " ".repeat(Number.isFinite(narrowest) ? Math.min(narrowest, 8) : 2);
}

/** One replacement in the textarea and the selection after it. */
export interface TextareaEdit {
  start: number;
  end: number;
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/** HTML that parses back to exactly `text`. */
export function plainTextHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

function outdentLine(line: string, unit: string): string {
  if (line.startsWith(unit)) return line.slice(unit.length);
  if (line.startsWith("\t")) return line.slice(1);
  const width = unit === "\t" ? 4 : unit.length;
  const run = line.match(/^ */)?.[0].length ?? 0;
  return line.slice(Math.min(run, width));
}

/**
 * What Tab (`outdent` false) or Shift+Tab does to `value` with this selection.
 * Tab inside one line puts the unit in place of the selection; Tab over
 * several lines, and Shift+Tab anywhere, indents or outdents each selected
 * line, leaving empty lines alone. Null when there is nothing to change.
 */
export function indentEdit(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  unit: string,
  outdent: boolean,
): TextareaEdit | null {
  const selected = value.slice(selectionStart, selectionEnd);
  if (!outdent && !selected.includes("\n")) {
    const caret = selectionStart + unit.length;
    return { start: selectionStart, end: selectionEnd, text: unit, selectionStart: caret, selectionEnd: caret };
  }

  const blockStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
  // A selection that ends at the start of a line leaves that line out.
  const lastIncluded = selectionEnd > selectionStart && value[selectionEnd - 1] === "\n"
    ? selectionEnd - 1
    : selectionEnd;
  const nextBreak = value.indexOf("\n", lastIncluded);
  const blockEnd = nextBreak === -1 ? value.length : nextBreak;
  const lines = value.slice(blockStart, blockEnd).split("\n");
  const changed = lines.map((line) => {
    if (outdent) return outdentLine(line, unit);
    return line.length === 0 ? line : unit + line;
  });
  const text = changed.join("\n");
  if (text === value.slice(blockStart, blockEnd)) return null;

  // The selection keeps its place in the text: the first line's change moves
  // its start (never before the line), the whole change moves its end.
  const firstDelta = changed[0].length - lines[0].length;
  const totalDelta = text.length - (blockEnd - blockStart);
  const nextStart = Math.max(blockStart, selectionStart + firstDelta);
  const nextEnd = selectionStart === selectionEnd
    ? nextStart
    : Math.max(nextStart, selectionEnd + totalDelta);
  return { start: blockStart, end: blockEnd, text, selectionStart: nextStart, selectionEnd: nextEnd };
}
