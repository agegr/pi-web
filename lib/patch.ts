import type { Translate } from "./i18n/types";

export type SplitDiffCellType = "context" | "removed" | "added" | "empty";

export interface SplitDiffCell {
  lineNo: number | null;
  text: string;
  type: SplitDiffCellType;
}

export type SplitDiffRow =
  | { type: "hunk"; text: string }
  // Unchanged lines a diff leaves out between two hunks. count is null when the
  // diff carries no line numbers to compute it from.
  | { type: "gap"; count: number | null }
  | { type: "line"; left: SplitDiffCell; right: SplitDiffCell };

export type SplitDiffGap = Extract<SplitDiffRow, { type: "gap" }>;

export interface SplitDiffFile {
  oldPath?: string;
  newPath?: string;
  rows: SplitDiffRow[];
}

interface PendingChangeLine {
  lineNo: number;
  text: string;
}

export function parseUnifiedPatch(text: string): SplitDiffFile[] | null {
  const files: SplitDiffFile[] = [];
  let current: SplitDiffFile | null = null;
  let pendingOldPath: string | undefined;
  let oldLineNo = 0;
  let newLineNo = 0;
  // Lines still expected in the current hunk body, from the @@ header counts.
  // While either is positive we are inside a hunk, where a line starting with
  // "--- "/"+++ " is a removed/added content line (e.g. "-- x"/"++ x"), not a
  // file header — checking for headers there splits one file into bogus extras.
  let hunkOldRemaining = 0;
  let hunkNewRemaining = 0;
  // Where the current file's previous hunk ends, from its @@ header: a hunk
  // starting further on leaves out the unchanged lines in between.
  let prevHunkEnd: { old: number; new: number } | null = null;
  let removed: PendingChangeLine[] = [];
  let added: PendingChangeLine[] = [];
  let changeMarkers: string[] = [];
  // Files that had an @@ header: lines before any carry no numbers of their own.
  const numbered = new Set<SplitDiffFile>();

  const emptyCell = (): SplitDiffCell => ({ lineNo: null, text: "", type: "empty" });
  const flushChanges = () => {
    if (!current) {
      removed = [];
      added = [];
      changeMarkers = [];
      return;
    }
    const count = Math.max(removed.length, added.length);
    for (let i = 0; i < count; i++) {
      const left = removed[i]
        ? { lineNo: removed[i].lineNo, text: removed[i].text, type: "removed" as const }
        : emptyCell();
      const right = added[i]
        ? { lineNo: added[i].lineNo, text: added[i].text, type: "added" as const }
        : emptyCell();
      current.rows.push({ type: "line", left, right });
    }
    for (const text of changeMarkers) current.rows.push({ type: "hunk", text });
    removed = [];
    added = [];
    changeMarkers = [];
  };

  // Without the line break that ends the patch, so the empty string after it is no line.
  for (const line of text.replace(/\r?\n$/, "").split(/\r?\n/)) {
    const insideHunk = hunkOldRemaining > 0 || hunkNewRemaining > 0;

    // File headers only appear between hunks, never inside a hunk body.
    if (!insideHunk) {
      if (line.startsWith("--- ")) {
        flushChanges();
        pendingOldPath = cleanPatchPath(line.slice(4), "a/");
        continue;
      }

      if (line.startsWith("+++ ")) {
        flushChanges();
        current = { oldPath: pendingOldPath, newPath: cleanPatchPath(line.slice(4), "b/"), rows: [] };
        files.push(current);
        prevHunkEnd = null;
        continue;
      }
    }

    const hunk = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunk) {
      if (!current) {
        current = { rows: [] };
        files.push(current);
      }
      flushChanges();
      numbered.add(current);
      oldLineNo = Number(hunk[1]);
      newLineNo = Number(hunk[3]);
      hunkOldRemaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
      hunkNewRemaining = hunk[4] === undefined ? 1 : Number(hunk[4]);
      // A side with no lines in the hunk names the line before it ("-5,0").
      const oldStart = hunkOldRemaining === 0 ? oldLineNo + 1 : oldLineNo;
      const newStart = hunkNewRemaining === 0 ? newLineNo + 1 : newLineNo;
      if (prevHunkEnd) {
        const oldGap = oldStart - prevHunkEnd.old;
        const newGap = newStart - prevHunkEnd.new;
        if (oldGap > 0 || newGap > 0) {
          current.rows.push({ type: "gap", count: oldGap === newGap ? oldGap : null });
        }
      }
      prevHunkEnd = { old: oldStart + hunkOldRemaining, new: newStart + hunkNewRemaining };
      current.rows.push({ type: "hunk", text: line });
      continue;
    }

    if (!current) continue;

    if (line.startsWith("\\ ")) {
      if (removed.length || added.length) changeMarkers.push(line);
      else current.rows.push({ type: "hunk", text: line });
      continue;
    }

    const prefix = line[0];
    const content = line.slice(1);

    // A blank context line may come without its leading space: Git leaves it out
    // under `diff.suppressBlankEmpty`, as does anything that trims line ends.
    const blankContext = line === "" && hunkOldRemaining > 0 && hunkNewRemaining > 0;

    if (prefix === " " || blankContext) {
      flushChanges();
      current.rows.push({
        type: "line",
        left: { lineNo: oldLineNo++, text: content, type: "context" },
        right: { lineNo: newLineNo++, text: content, type: "context" },
      });
      if (hunkOldRemaining > 0) hunkOldRemaining--;
      if (hunkNewRemaining > 0) hunkNewRemaining--;
    } else if (prefix === "-") {
      removed.push({ lineNo: oldLineNo++, text: content });
      if (hunkOldRemaining > 0) hunkOldRemaining--;
    } else if (prefix === "+") {
      added.push({ lineNo: newLineNo++, text: content });
      if (hunkNewRemaining > 0) hunkNewRemaining--;
    } else if (line !== "") {
      flushChanges();
      current.rows.push({ type: "hunk", text: line });
    }
  }

  flushChanges();

  // A patch written without @@ headers ("--- a/x", "+++ b/x", then -/+ lines)
  // gives no line numbers; counting from 0 would show made-up ones.
  for (const file of files) {
    if (numbered.has(file)) continue;
    for (const row of file.rows) {
      if (row.type !== "line") continue;
      row.left.lineNo = null;
      row.right.lineNo = null;
    }
  }

  const parsed = files.filter((file) => file.rows.some((row) => row.type === "line"));
  return parsed.length > 0 ? parsed : null;
}

/**
 * Whether every line of a patch is on one side: a file created or deleted
 * whole. An edit keeps unchanged lines on both sides, even one that only adds.
 */
export function isOneSidedPatch(patch: string): boolean {
  const rows = (parseUnifiedPatch(patch) ?? []).flatMap((file) => file.rows)
    .filter((row): row is Extract<SplitDiffRow, { type: "line" }> => row.type === "line");
  return rows.length > 0
    && (rows.every((row) => row.left.type === "empty") || rows.every((row) => row.right.type === "empty"));
}

/** One line of a single-column diff: old and new numbering, whichever applies. */
export interface UnifiedDiffLine {
  type: "context" | "removed" | "added";
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

/**
 * One file's rows as a single column. A pair the split view puts side by side
 * becomes two lines, the removed one above the added one, and a context row
 * becomes one line instead of two copies of itself. Hunk headers carry no file
 * content, as in the split view; a gap between hunks stays a gap.
 */
export function unifiedDiffLines(file: SplitDiffFile): Array<UnifiedDiffLine | SplitDiffGap> {
  const lines: Array<UnifiedDiffLine | SplitDiffGap> = [];
  for (const row of file.rows) {
    if (row.type === "hunk") continue;
    if (row.type === "gap") {
      lines.push(row);
      continue;
    }
    if (row.left.type === "context" && row.right.type === "context") {
      lines.push({
        type: "context",
        text: row.right.text,
        oldLineNo: row.left.lineNo,
        newLineNo: row.right.lineNo,
      });
      continue;
    }
    if (row.left.type !== "empty") {
      lines.push({ type: "removed", text: row.left.text, oldLineNo: row.left.lineNo, newLineNo: null });
    }
    if (row.right.type !== "empty") {
      lines.push({ type: "added", text: row.right.text, oldLineNo: null, newLineNo: row.right.lineNo });
    }
  }
  return lines;
}

/** A gap row's known count as "N unchanged lines" in the UI language. */
export function diffGapLabel(count: number, t: Translate): string {
  return count === 1 ? t("diff.unchangedLine") : t("diff.unchangedLines", { count });
}

const C_ESCAPES: Record<string, number> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  '"': 0x22,
  "\\": 0x5c,
};

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

// Git's core.quotePath and GNU diff -u wrap paths with non-ASCII bytes, quotes,
// backslashes or control characters in "..." with C escapes and octal UTF-8 bytes.
function unquotePatchPath(raw: string): string | null {
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith('"')) return null;
  const bytes: number[] = [];
  for (let i = 1; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '"') {
      const rest = trimmed.slice(i + 1);
      return rest === "" || rest.startsWith("\t") || /^\s+$/.test(rest)
        ? utf8Decoder.decode(Uint8Array.from(bytes))
        : null;
    }
    if (ch !== "\\") {
      const cp = trimmed.codePointAt(i)!;
      const piece = String.fromCodePoint(cp);
      if (piece.length === 2) i++;
      bytes.push(...utf8Encoder.encode(piece));
      continue;
    }
    if (++i >= trimmed.length) return null;
    const esc = trimmed[i];
    if (esc >= "0" && esc <= "7") {
      const maxDigits = esc <= "3" ? 3 : 2;
      let octal = esc;
      while (octal.length < maxDigits && i + 1 < trimmed.length && trimmed[i + 1] >= "0" && trimmed[i + 1] <= "7") {
        octal += trimmed[++i];
      }
      bytes.push(Number.parseInt(octal, 8));
      continue;
    }
    const mapped = C_ESCAPES[esc];
    if (mapped !== undefined) bytes.push(mapped);
    else bytes.push(...utf8Encoder.encode(esc));
  }
  return null;
}

// /dev/null has no file on that side: the path is left out, as apply_patch
// previews leave out an added file's old path and a deleted file's new path.
// gitPrefix is git's a/ (old side) or b/ (new side), not part of the path.
function cleanPatchPath(path: string, gitPrefix: "a/" | "b/"): string | undefined {
  const cleaned = unquotePatchPath(path) ?? path.split("\t")[0].trim();
  if (cleaned === "/dev/null") return undefined;
  return cleaned.startsWith(gitPrefix) ? cleaned.slice(gitPrefix.length) : cleaned;
}
