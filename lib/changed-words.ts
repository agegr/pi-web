/** A changed stretch of a line: [start, end) in UTF-16 code units. */
export type WordRange = readonly [number, number];

/** The stretches that differ between a removed line and the line that replaced it. */
export interface ChangedWords {
  removed: WordRange[];
  added: WordRange[];
}

// Lines longer than this (minified code) are not compared: the whole row's color says enough.
const MAX_LINE_CHARS = 10_000;
// The longest-common-subsequence table between the two middles, at most this many cells.
const MAX_LCS_CELLS = 40_000;
// Below this share of the line's non-space characters left unchanged, the lines have
// nothing useful in common and marking would paint nearly all of both.
const MIN_SHARED = 0.3;

// Scripts written without spaces between words: one character is one word, so a
// changed character does not mark the whole sentence around it.
const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";
// A word, a run of whitespace, or any other single character (punctuation).
const TOKEN = new RegExp(`[${UNSPACED}]|(?:(?![${UNSPACED}])[\\p{L}\\p{N}\\p{M}_])+|\\s+|[^]`, "gu");
const WHITESPACE = /^\s+$/;

function tokenize(line: string): string[] {
  return line.match(TOKEN) ?? [];
}

function nonSpaceLength(token: string): number {
  return WHITESPACE.test(token) ? 0 : token.length;
}

/**
 * Which tokens of each side the other lacks, between their common start and end: a longest
 * common subsequence of tokens when the table is small enough, else the whole middle.
 */
function changedTokens(oldTokens: string[], newTokens: string[]): { oldChanged: boolean[]; newChanged: boolean[] } {
  const oldChanged = new Array<boolean>(oldTokens.length).fill(false);
  const newChanged = new Array<boolean>(newTokens.length).fill(false);
  let start = 0;
  while (start < oldTokens.length && start < newTokens.length && oldTokens[start] === newTokens[start]) start++;
  let oldEnd = oldTokens.length;
  let newEnd = newTokens.length;
  while (oldEnd > start && newEnd > start && oldTokens[oldEnd - 1] === newTokens[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const n = oldEnd - start;
  const m = newEnd - start;
  if (n === 0 || m === 0 || n * m > MAX_LCS_CELLS) {
    oldChanged.fill(true, start, oldEnd);
    newChanged.fill(true, start, newEnd);
    return { oldChanged, newChanged };
  }
  // lengths[i * (m + 1) + j]: the LCS of old[start + i..] and new[start + j..].
  const width = m + 1;
  const lengths = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lengths[i * width + j] = oldTokens[start + i] === newTokens[start + j]
        ? lengths[(i + 1) * width + j + 1] + 1
        : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldTokens[start + i] === newTokens[start + j]) {
      i++;
      j++;
    } else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
      oldChanged[start + i++] = true;
    } else {
      newChanged[start + j++] = true;
    }
  }
  oldChanged.fill(true, start + i, oldEnd);
  newChanged.fill(true, start + j, newEnd);
  return { oldChanged, newChanged };
}

/**
 * The changed tokens as ranges: changed tokens that only whitespace separates make one range,
 * and a range never starts or ends on whitespace.
 */
function rangesOf(tokens: string[], changed: boolean[]): WordRange[] {
  const ranges: WordRange[] = [];
  let offset = 0;
  let open: [number, number] | null = null;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const end = offset + token.length;
    if (!WHITESPACE.test(token)) {
      if (changed[index]) {
        if (open) open[1] = end;
        else open = [offset, end];
      } else if (open) {
        ranges.push(open);
        open = null;
      }
    }
    offset = end;
  }
  if (open) ranges.push(open);
  return ranges;
}

/**
 * The words that changed between a removed line and the one added in its place, as pi's TUI
 * marks them (`renderIntraLineDiff()`): words, whitespace and punctuation compared, the shared
 * indentation left out. Null when the lines are equal, too long to compare, or share too little
 * for marks to point at anything.
 */
export function changedWords(oldLine: string, newLine: string): ChangedWords | null {
  if (oldLine === newLine || oldLine.length > MAX_LINE_CHARS || newLine.length > MAX_LINE_CHARS) return null;
  const oldTokens = tokenize(oldLine);
  const newTokens = tokenize(newLine);
  const { oldChanged, newChanged } = changedTokens(oldTokens, newTokens);

  let shared = 0;
  let oldTotal = 0;
  let newTotal = 0;
  oldTokens.forEach((token, index) => {
    const length = nonSpaceLength(token);
    oldTotal += length;
    if (!oldChanged[index]) shared += length;
  });
  for (const token of newTokens) newTotal += nonSpaceLength(token);
  if (shared < MIN_SHARED * Math.max(oldTotal, newTotal)) return null;

  const removed = rangesOf(oldTokens, oldChanged);
  const added = rangesOf(newTokens, newChanged);
  return removed.length || added.length ? { removed, added } : null;
}
