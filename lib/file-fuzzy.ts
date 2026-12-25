// Pure helpers for the chat input's @ file autocomplete. Mirrors the pi TUI's
// behavior: @ triggers at line start or after whitespace, entries are ranked
// with the TUI's scoreEntry ladder, and completions insert "relative/path ".
//
// The `@` only opens the search and never stays in the text: models copy it
// into tool paths, and pi's file tools take a path as given since 1.11.0, so
// `@src/app.ts` would name a file in a folder called `@src`.

import { splitAtPath } from "./at-path";

export interface AtQueryMatch {
  /** Index of the token in the text: its "@", or the path once a folder row removed it */
  start: number;
  /** Text typed after the "@" (quotes stripped); may be empty */
  query: string;
  /** True when the token uses the "..." quoted form */
  quoted: boolean;
  /** What a picked row inserted, for the menu to go on without an `@`: inside a folder, or on a backspace into a file. */
  folder?: {
    /** The text before the token. */
    before: string;
    /** What the row inserted, up to the caret. */
    inserted: string;
  };
}

export interface FileIndexEntry {
  /**
   * The path to insert. An index entry's is relative to the
   * session cwd, "/"-separated, no trailing slash; a listed directory's is
   * under the prefix as typed (`../`, `~/`, `/abs`, `C:\Users\`), separators
   * included as typed.
   */
  path: string;
  isDir: boolean;
}

/** What `/api/file-index/browse` answers: one directory's entries under the typed prefix. */
export interface PathListingResponse {
  entries?: FileIndexEntry[];
  /** True when more entries matched than the server lists. */
  truncated?: boolean;
}

/**
 * Detect an @ file token immediately before the cursor. The @ must be at the
 * start of the text or preceded by whitespace (same rule as the TUI), so
 * emails like foo@bar never trigger. Supports the in-progress quoted form
 * @"my dir/fi so drill-down into space-containing paths keeps working.
 */
export function extractAtQuery(textBeforeCursor: string): AtQueryMatch | null {
  const quoted = /(?:^|\s)@"([^"\n]*)$/.exec(textBeforeCursor);
  if (quoted) {
    return {
      start: textBeforeCursor.length - (quoted[1].length + 2),
      query: quoted[1],
      quoted: true,
    };
  }
  const plain = /(?:^|\s)@([^\s"]*)$/.exec(textBeforeCursor);
  if (plain) {
    return {
      start: textBeforeCursor.length - (plain[1].length + 1),
      query: plain[1],
      quoted: false,
    };
  }
  return null;
}

/**
 * The file token before the caret: the folder a row just inserted while the
 * text still continues it, else an @ token. A folder is left as soon as the
 * text before it or the folder itself changes, or the token ends.
 */
export function nextAtQuery(previous: AtQueryMatch | null, text: string, caret: number): AtQueryMatch | null {
  const beforeCaret = text.slice(0, caret);
  const folder = previous?.folder;
  if (folder && beforeCaret.startsWith(folder.before + folder.inserted)) {
    const token = beforeCaret.slice(folder.before.length);
    const quoted = token.startsWith('"');
    if (quoted ? /^"[^"\n]*$/.test(token) : /^[^\s"]*$/.test(token)) {
      return { start: folder.before.length, query: quoted ? token.slice(1) : token, quoted, folder };
    }
  }
  return extractAtQuery(beforeCaret);
}

/**
 * The entries of an earlier listing that a query naming the same directory
 * still matches, for while that query's own listing is in flight: the
 * segment begun narrows them the way the server matches, so typing on inside
 * a directory never blanks the menu. Another directory, or no earlier
 * listing, gives nothing to show. A listing the server capped can lack a row
 * the longer segment still matches; its own answer brings it.
 */
export function narrowPathListing(
  query: string,
  last: { query: string; data: PathListingResponse } | null,
): FileIndexEntry[] {
  const begun = splitAtPath(query);
  const listed = last && splitAtPath(last.query);
  if (!begun || !listed || !last || listed.displayBase !== begun.displayBase) return [];
  return filterPathEntries(last.data.entries ?? [], begun.displayBase, begun.namePrefix);
}

function pathDepth(p: string): number {
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "/") depth++;
  }
  return depth;
}

/**
 * Build the entry list from the server's flat file list, deriving directory
 * entries from file paths (the index API only returns files). Base order is
 * shallow-first then alphabetical, which is what an empty @ query shows.
 */
export function buildEntriesFromFiles(files: string[]): FileIndexEntry[] {
  const dirs = new Set<string>();
  for (const f of files) {
    let idx = f.indexOf("/");
    while (idx !== -1) {
      dirs.add(f.slice(0, idx));
      idx = f.indexOf("/", idx + 1);
    }
  }
  // One list per depth: only paths of one depth are ever compared, and by their names alone.
  const byDepth: FileIndexEntry[][] = [];
  const add = (path: string, isDir: boolean) => (byDepth[pathDepth(path)] ??= []).push({ path, isDir });
  for (const d of dirs) add(d, true);
  for (const f of files) if (f) add(f, false);
  const { compare } = new Intl.Collator();
  return byDepth.flatMap((entries) => entries.sort((a, b) => compare(a.path, b.path)));
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}

/**
 * TUI scoreEntry ladder (exact 100 / prefix 80 / substring 50 / path substring
 * 30, directories +10) plus a low-weight subsequence fallback so genuinely
 * fuzzy queries like "chinp" still find components/ChatInput.tsx.
 *
 * Queries containing "/" are ranked against the full relative path instead of
 * the basename — this is what makes drill-down work: after inserting "@src/",
 * the query "src/" prefix-matches every entry inside src/ (and excludes the
 * src directory itself, since "src" does not start with "src/"). The
 * subsequence fallback stays, so `lib/fuzzy` still finds lib/file-fuzzy.ts.
 * A `./` or `../` token never reaches this: it names a directory to list
 * (`isOutsideCwdPathQuery()`), whose names are matched by `filterPathEntries()`.
 */
function scoreEntry(entry: FileIndexEntry, lowerQuery: string, lowerPath = entry.path.toLowerCase()): number {
  let score = 0;
  if (lowerQuery.includes("/")) {
    if (lowerPath === lowerQuery) score = 100;
    else if (lowerPath.startsWith(lowerQuery)) score = 80;
    else if (lowerPath.includes(lowerQuery)) score = 50;
    else if (isSubsequence(lowerQuery, lowerPath)) score = 10;
  } else {
    const slash = lowerPath.lastIndexOf("/");
    const lowerName = slash === -1 ? lowerPath : lowerPath.slice(slash + 1);
    if (lowerName === lowerQuery) score = 100;
    else if (lowerName.startsWith(lowerQuery)) score = 80;
    else if (lowerName.includes(lowerQuery)) score = 50;
    else if (lowerPath.includes(lowerQuery)) score = 30;
    else if (isSubsequence(lowerQuery, lowerPath)) score = 10;
  }
  if (entry.isDir && score > 0) score += 10;
  return score;
}

export const AT_RESULT_LIMIT = 20;

/** An index's paths in lower case, kept as long as the index: every keystroke reads them all. */
const lowerPaths = new WeakMap<readonly FileIndexEntry[], string[]>();

/**
 * The best matches of an index from `buildEntriesFromFiles()`. Its order, shallow first and then
 * alphabetical, is the order of equal matches, so the first ones found of each score are the ones
 * shown and nothing is sorted.
 */
export function filterFileEntries(
  entries: FileIndexEntry[],
  query: string,
  limit: number = AT_RESULT_LIMIT,
): FileIndexEntry[] {
  const lowerQuery = query.toLowerCase();
  if (!lowerQuery) return entries.slice(0, limit);

  let lower = lowerPaths.get(entries);
  if (!lower) lowerPaths.set(entries, lower = entries.map((entry) => entry.path.toLowerCase()));

  const byScore = new Map<number, FileIndexEntry[]>();
  for (let index = 0; index < entries.length; index += 1) {
    const score = scoreEntry(entries[index], lowerQuery, lower[index]);
    if (score === 0) continue;
    const found = byScore.get(score);
    if (!found) byScore.set(score, [entries[index]]);
    else if (found.length < limit) found.push(entries[index]);
  }
  return [...byScore].sort(([a], [b]) => b - a).flatMap(([, found]) => found).slice(0, limit);
}

/**
 * One directory's listing filtered and ordered for the @ menu: folders first,
 * then the better name match, then alphabetically. A listed entry's path
 * starts with the prefix as typed, so the segment begun is matched against
 * the name alone — exact, prefix, substring, or the letters in order, the
 * same ladder the index uses for a name query.
 */
export function filterPathEntries(
  entries: readonly FileIndexEntry[],
  displayBase: string,
  segment: string,
): FileIndexEntry[] {
  const lowerQuery = segment.toLowerCase();
  const scored: Array<{ entry: FileIndexEntry; score: number }> = [];
  for (const entry of entries) {
    const score = scoreEntry({ path: entry.path.slice(displayBase.length), isDir: false }, lowerQuery);
    if (score > 0) scored.push({ entry, score });
  }
  scored.sort((a, b) =>
    Number(b.entry.isDir) - Number(a.entry.isDir)
    || b.score - a.score
    || a.entry.path.localeCompare(b.entry.path));
  return scored.map((s) => s.entry);
}

export interface AtInsertion {
  /** Text that replaces the @token */
  text: string;
  /** Caret position relative to the start of `text` after insertion */
  cursorOffset: number;
}

/** Resolve a cwd-relative mention path to an absolute forward-slash path for the model. */
export function absoluteMentionPath(cwd: string | null | undefined, entryPath: string): string {
  const normalized = entryPath.replace(/\\/g, "/");
  if (!cwd) return entryPath;
  if (normalized.startsWith("~/")) return normalized;
  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/")) return normalized;
  const base = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const joined = base ? `${base}/${normalized}` : normalized;
  const drive = /^[A-Za-z]:/.test(joined);
  const unc = !drive && joined.startsWith("//");
  const prefix = drive ? `${joined.slice(0, 2)}/` : unc ? "//" : "/";
  const rest = drive ? joined.slice(2) : unc || joined.startsWith("/") ? joined.replace(/^\/+/, "") : joined;
  const segments: string[] = [];
  for (const segment of rest.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return prefix + segments.join("/");
}

/**
 * A path as the prompt text holds it, as the TUI writes it: quoted when it has
 * spaces. A path that starts the prompt must not read as a command, so `!date`
 * becomes `./!date` (a shell command otherwise) and `/export`, a file directly
 * under the root, is quoted (a slash command otherwise).
 */
function pathText(path: string, forceQuotes = false): string {
  const text = path.startsWith("!") ? `./${path}` : path;
  return forceQuotes || /\s/.test(text) || /^\/[^/]+$/.test(text) ? `"${text}"` : text;
}

/**
 * Replacement for the @token when a suggestion is confirmed. Mirrors the
 * TUI's buildCompletionValue/applyCompletion, whose editor drops the `@`:
 * - Files close the token: "path " (quoted when the path contains spaces),
 *   caret after the trailing space.
 * - Directories keep the menu open for drill-down (`nextAtQuery()`): "dir/"
 *   with no trailing space. Quoted directories are inserted CLOSED ("my dir/")
 *   with the caret placed before the closing quote, so both further typing and
 *   manual completion keep the token well-formed.
 * - With `cwd`, the completed path is absolute with forward slashes (the web
 *   composer names the full location in the prompt, not just a basename).
 */
export function buildAtInsertText(entryPath: string, isDir: boolean, forceQuotes = false, cwd?: string | null): AtInsertion {
  const path = absoluteMentionPath(cwd, entryPath);
  const text = pathText(isDir ? `${path}/` : path, forceQuotes);
  if (isDir) return { text, cursorOffset: text.endsWith('"') ? text.length - 1 : text.length };
  return { text: `${text} `, cursorOffset: text.length + 1 };
}

/**
 * Closed mention for one-shot inserts (e.g. the file explorer's Mention
 * button). Unlike buildAtInsertText there is no drill-down: directories are
 * closed too, with a trailing "/" and a trailing space.
 */
export function buildAtMentionText(entryPath: string, isDir: boolean, cwd?: string | null): string {
  const path = absoluteMentionPath(cwd, entryPath);
  return `${pathText(isDir ? `${path}/` : path)} `;
}

/** Closed file mention scoped to one logical line or an inclusive line range. */
export function buildFileLineMentionText(entryPath: string, startLine: number, endLine: number, cwd?: string | null): string {
  const firstLine = Math.max(1, Math.min(startLine, endLine));
  const lastLine = Math.max(1, Math.max(startLine, endLine));
  const lineSuffix = firstLine === lastLine ? `:${firstLine}` : `:${firstLine}-${lastLine}`;
  return `${pathText(absoluteMentionPath(cwd, entryPath))}${lineSuffix} `;
}

/** Mentions for several entries; a folder's ends in `/`. */
export function buildAtMentionsText(entries: ReadonlyArray<{ path: string; isDir: boolean }>, cwd?: string | null): string {
  return entries.map((entry) => buildAtMentionText(entry.path, entry.isDir, cwd)).join("");
}
