import { eastAsianWidth } from "get-east-asian-width";

const ANSI_ESCAPE_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;
const ANSI_ESCAPE_AT_RE = /\x1B(?:\][^\x07\x1B]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/y;
// pi-tui's zero-width APC markers: CURSOR_MARKER `\x1B_pi:c\x07` and the fake cursor's
// FAKE_CURSOR_START / FAKE_CURSOR_END (`\x1B_pi:fc\x07`, `\x1B_pi:/fc\x07`). A marker never spans a
// line: an unterminated one must not swallow the text up to a later BEL.
export const TUI_CURSOR_MARKER_RE = /\x1B_pi:[^\x07\x1B\n]*(?:\x07|\x1B\\)/g;
// pi's TUI draws the text between the fake cursor's markers in reverse video when the terminal's
// own cursor is hidden (`TUI.resolveFakeCursors()`), and a page has no terminal cursor. A line cut
// right after the cursor cell loses the end marker, so the cursor then runs to the line's end.
const FAKE_CURSOR_RE = /\x1B_pi:fc\x07([^\n]*?)(?:\x1B_pi:\/fc\x07|$)/gm;

/** A component's lines as pi's TUI writes them: the fake cursor in reverse video, no markers. */
export function resolveTuiCursorMarkers(text: string): string {
  if (!text.includes("\x1B_pi:")) return text;
  return text.replace(FAKE_CURSOR_RE, "\x1B[7m$1\x1B[27m").replace(TUI_CURSOR_MARKER_RE, "");
}

export function stripAnsi(text: string): string {
  // Called on whole streamed replies: text with no ESC skips both scans.
  if (!text.includes("\x1B")) return text;
  return text.replace(TUI_CURSOR_MARKER_RE, "").replace(ANSI_ESCAPE_RE, "");
}

const SGR_AT_RE = /\x1B\[([0-9;:]*)m/y;
const SGR_RE = /\x1B\[([0-9;:]*)m/g;

/**
 * An SGR sequence's parameters, one entry per attribute. An extended colour keeps its arguments,
 * written with `;` (`38;5;n`, `38;2;r;g;b`, also from the `38:2::r:g:b` form); any other
 * attribute with `:` sub-parameters (`4:3`, a curly underline) stays one entry, as written.
 */
function sgrAttributes(params: string): string[] {
  const groups = params.split(";");
  const attributes: string[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    if (group.includes(":")) {
      const [code, mode, ...args] = group.split(":");
      if ((code === "38" || code === "48" || code === "58") && mode === "5") attributes.push(`${code};5;${args[0] ?? ""}`);
      else if ((code === "38" || code === "48" || code === "58") && mode === "2") attributes.push(`${code};2;${args.slice(-3).join(";")}`);
      else attributes.push(group);
      continue;
    }
    if ((group === "38" || group === "48" || group === "58") && (groups[i + 1] === "5" || groups[i + 1] === "2")) {
      const length = groups[i + 1] === "5" ? 3 : 5;
      attributes.push(groups.slice(i, i + length).join(";"));
      i += length - 1;
    } else {
      attributes.push(group === "" ? "0" : String(Number(group)));
    }
  }
  return attributes;
}

function isForeground(attribute: string): boolean {
  const code = Number(attribute.split(";")[0]);
  return (code >= 30 && code <= 38) || (code >= 90 && code <= 97);
}

function isBackground(attribute: string): boolean {
  const code = Number(attribute.split(";")[0]);
  return (code >= 40 && code <= 48) || (code >= 100 && code <= 107);
}

interface SgrPaint {
  /** Whether a background colour is on. */
  background: boolean;
  /** Whether reverse video (SGR 7) is on. */
  reverse: boolean;
}

function paintAfterSgr(params: string, paint: SgrPaint): SgrPaint {
  let { background, reverse } = paint;
  for (const attribute of sgrAttributes(params)) {
    if (attribute === "0") {
      background = false;
      reverse = false;
    } else if (attribute === "49") background = false;
    else if (attribute === "7") reverse = true;
    else if (attribute === "27") reverse = false;
    else if (isBackground(attribute)) background = true;
  }
  return { background, reverse };
}

/** The same colour drawn on the other plane: `31` and `41`, `38;5;n` and `48;5;n`, `91` and `101`. */
function swapPlane(attribute: string): string {
  const [code, ...rest] = attribute.split(";");
  return [String(Number(code) + (isForeground(attribute) ? 10 : -10)), ...rest].join(";");
}

export interface AnsiRun {
  text: string;
  /** Whether the run is drawn in reverse video; its SGR colours are already swapped. */
  reverse: boolean;
}

/**
 * Splits terminal text into runs in and out of reverse video (SGR 7), which ansi_up does not
 * draw. Inside a reversed run every colour is written on the other plane, so a renderer that
 * gives the run the default colours swapped draws what a terminal does: an explicit foreground
 * becomes the background and the other way round, a default one the other plane's default.
 */
export function splitReverseVideo(text: string): AnsiRun[] {
  if (!text.includes("\x1B[")) return [{ text, reverse: false }];
  const runs: AnsiRun[] = [];
  let fg: string | null = null;
  let bg: string | null = null;
  let reverse = false;
  let current: AnsiRun = { text: "", reverse: false };
  let last = 0;
  for (const match of text.matchAll(SGR_RE)) {
    current.text += text.slice(last, match.index);
    last = match.index + match[0].length;
    const wasReverse = reverse;
    let kept: string[] = [];
    for (const attribute of sgrAttributes(match[1])) {
      if (attribute === "0") {
        fg = bg = null;
        reverse = false;
        kept = ["0"];
      } else if (attribute === "7") reverse = true;
      else if (attribute === "27") reverse = false;
      else if (attribute === "39") fg = null;
      else if (attribute === "49") bg = null;
      else if (isForeground(attribute)) fg = attribute;
      else if (isBackground(attribute)) bg = attribute;
      else kept.push(attribute);
    }
    if (reverse !== current.reverse) {
      if (current.text) runs.push(current);
      current = { text: "", reverse };
    }
    if (!wasReverse && !reverse) {
      current.text += match[0];
      continue;
    }
    const colours = reverse
      ? [bg ? swapPlane(bg) : "39", fg ? swapPlane(fg) : "49"]
      : [fg ?? "39", bg ?? "49"];
    current.text += `\x1B[${[...kept, ...colours].join(";")}m`;
  }
  current.text += text.slice(last);
  if (current.text) runs.push(current);
  return runs;
}

/**
 * Whether a terminal line shows nothing: no character but whitespace, and no whitespace on a
 * background colour or in reverse video either (a component draws a bar or a rule as coloured
 * spaces, an input its cursor as a reversed one).
 */
export function isBlankAnsiLine(line: string): boolean {
  if (!line.includes("\x1B")) return line.trim() === "";
  return visibleCharPositions(resolveTuiCursorMarkers(line)).every(
    (position) => !position.painted && position.char.trim() === "",
  );
}

/**
 * The characters a terminal line shows, each with whether it is painted: on a background colour or
 * in reverse video, so even a space shows (a drawn bar, a cursor).
 */
function visibleCharPositions(text: string): Array<{ start: number; end: number; char: string; painted: boolean }> {
  const positions: Array<{ start: number; end: number; char: string; painted: boolean }> = [];
  let paint: SgrPaint = { background: false, reverse: false };
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) === 0x1b) {
      SGR_AT_RE.lastIndex = i;
      const sgr = SGR_AT_RE.exec(text);
      if (sgr) {
        paint = paintAfterSgr(sgr[1], paint);
        i += sgr[0].length;
        continue;
      }
      ANSI_ESCAPE_AT_RE.lastIndex = i;
      const escape = ANSI_ESCAPE_AT_RE.exec(text);
      if (escape) {
        i += escape[0].length;
        continue;
      }
    }
    const codePoint = text.codePointAt(i);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    positions.push({ start: i, end: i + char.length, char, painted: paint.background || paint.reverse });
    i += char.length;
  }
  return positions;
}

function removeVisibleCharAt(text: string, index: number): string {
  const positions = visibleCharPositions(text);
  const pos = positions[index];
  if (!pos) return text;
  return text.slice(0, pos.start) + text.slice(pos.end);
}

function firstVisibleChar(text: string): string | undefined {
  return visibleCharPositions(text)[0]?.char;
}

function lastNonSpaceVisibleCharIndex(text: string): number {
  const positions = visibleCharPositions(text);
  for (let i = positions.length - 1; i >= 0; i--) {
    if (positions[i].char.trim() !== "") return i;
  }
  return -1;
}

/** Drops the trailing spaces a line shows as nothing, keeping the escapes between them. */
function trimEndVisibleSpaces(text: string): string {
  const positions = visibleCharPositions(text);
  let next = text;
  for (let i = positions.length - 1; i >= 0; i--) {
    const position = positions[i];
    if (position.painted || position.char.trim() !== "") break;
    next = next.slice(0, position.start) + next.slice(position.end);
  }
  return next;
}

export function normalizeCustomPanelLines(lines: string[]): string[] {
  const horizontalFrameLine = /^[┌├└╭╰][─┬┴┼]+[┐┤┘╮╯]$/;
  const normalized: string[] = [];

  for (const rawLine of lines) {
    const lineWithoutCursor = resolveTuiCursorMarkers(rawLine);
    const plain = stripAnsi(lineWithoutCursor).trimEnd();
    if (horizontalFrameLine.test(plain)) continue;

    let line = lineWithoutCursor;
    const first = firstVisibleChar(line);
    if (first === "│" || first === "┃") {
      line = removeVisibleCharAt(line, 0);
      if (firstVisibleChar(line) === " ") line = removeVisibleCharAt(line, 0);
    }

    const rightBorderIndex = lastNonSpaceVisibleCharIndex(line);
    const rightBorder = rightBorderIndex >= 0 ? visibleCharPositions(line)[rightBorderIndex]?.char : undefined;
    if (rightBorder === "│" || rightBorder === "┃") {
      line = removeVisibleCharAt(line, rightBorderIndex);
    }

    normalized.push(trimEndVisibleSpaces(line));
  }

  // A row of painted spaces shows: a `Box`'s vertical padding, a bar, an empty input's cursor.
  while (normalized.length > 0 && isBlankAnsiLine(normalized[0])) normalized.shift();
  while (normalized.length > 0 && isBlankAnsiLine(normalized[normalized.length - 1])) normalized.pop();
  return normalized.length ? normalized : lines.map(resolveTuiCursorMarkers);
}

// A wide character takes two terminal columns, but a page's monospace font
// draws it at its own width: a CJK fallback face gives 1em where two columns
// are 1.2em, so every CJK line of a boxed panel ends short of its border.
// Firefox ships Intl.Segmenter from 125 and the build targets 111 (package.json
// browserslist): there, code points stand in for graphemes, so a ZWJ emoji or a
// combining mark counts and boxes apart, and nothing throws at load.
let graphemeSegmenter: Intl.Segmenter | null | undefined;
function graphemes(text: string): Iterable<string> {
  if (graphemeSegmenter === undefined) {
    graphemeSegmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  }
  if (!graphemeSegmenter) return Array.from(text);
  return Array.from(graphemeSegmenter.segment(text), ({ segment }) => segment);
}
const NON_ASCII_RE = /[^\x00-\x7E]/;
const LEADING_NON_PRINTING_RE = /^[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{M}]+/u;
const HALFWIDTH_KANA_RE = /^[\uFF61-\uFF9F]+$/u;
const SYMBOL_RE = /^\p{S}/u;

/** Terminal columns of one grapheme, as pi-tui's `visibleWidth()` counts them for it. */
export function graphemeCells(grapheme: string): number {
  if (grapheme.length === 1) {
    const code = grapheme.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) return 1;
  }
  const base = grapheme.replace(LEADING_NON_PRINTING_RE, "");
  const cp = base.codePointAt(0);
  if (cp === undefined) return 0;
  // In pi-tui a halfwidth voicing mark takes a cell even when segmented with its kana.
  if (HALFWIDTH_KANA_RE.test(base)) return base.length;
  // Emoji presentation, ZWJ sequences and regional indicators take two cells in pi-tui.
  if (base.includes("\uFE0F") || base.includes("\u200D") || (cp >= 0x1f1e6 && cp <= 0x1f1ff)) return 2;
  return eastAsianWidth(cp);
}

/** Terminal columns of a line without escapes. */
export function terminalWidth(text: string): number {
  if (!NON_ASCII_RE.test(text)) return text.length;
  let columns = 0;
  for (const segment of graphemes(text)) columns += graphemeCells(segment);
  return columns;
}

/**
 * The cells a grapheme must be boxed in to keep its terminal columns, or 0 to
 * leave it as text. Wide characters, and symbols a fallback face may draw at
 * its own width (☑, ✓). Halfwidth kana also use a fallback face, often narrower
 * than a column. Other letters stay text: the monospace font draws them at
 * one column, and a box would cut a word apart (right-to-left order, joining,
 * line breaks). Box drawing and arrows come from the "Terminal Drawing" faces
 * (app/globals.css), already sized to the column.
 */
function boxedCells(grapheme: string): number {
  const cells = graphemeCells(grapheme);
  if (cells === 2) return 2;
  if (cells !== 1) return 0;
  if (HALFWIDTH_KANA_RE.test(grapheme)) return 1;
  if (!SYMBOL_RE.test(grapheme)) return 0;
  const cp = grapheme.codePointAt(0)!;
  return (cp >= 0x2190 && cp <= 0x21ff) || (cp >= 0x2500 && cp <= 0x259f) ? 0 : 1;
}

/**
 * Puts the characters of `ansi_up`'s HTML that a font may draw off the column
 * grid in a box of their terminal width (`.ansi-cell-1` / `.ansi-cell-2`), so
 * text laid out in pi's terminal columns keeps them. Tags and their attributes
 * are left alone; entities are ASCII and never wrapped.
 */
export function wrapTerminalCells(html: string): string {
  if (!NON_ASCII_RE.test(html)) return html;
  return html.split(/(<[^>]*>)/).map((part, index) => {
    if (index % 2 === 1 || !NON_ASCII_RE.test(part)) return part;
    let out = "";
    for (const segment of graphemes(part)) {
      const cells = NON_ASCII_RE.test(segment) ? boxedCells(segment) : 0;
      out += cells ? `<span class="ansi-cell-${cells}">${segment}</span>` : segment;
    }
    return out;
  }).join("");
}
