// The syntax of an @ token that names a path: which tokens list a directory
// instead of filtering the project index, and how such a token splits into
// the prefix every entry is displayed under and the segment begun. Pure
// string work with nothing from Node, so the composer and the server's
// lib/path-listing.ts read the same token the same way.

const WINDOWS_ABSOLUTE_RE = /^[a-zA-Z]:[\\/]/;
const UNC_RE = /^\\\\/;
const DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;

/** `C:\`, `C:/`, `\\host\share`: a backslash separates inside these only. */
export function isWindowsPathSyntax(value: string): boolean {
  return WINDOWS_ABSOLUTE_RE.test(value) || UNC_RE.test(value);
}

/**
 * True for an @ token that names a directory to list instead of a query to
 * filter the project index by: a path from the filesystem root, home, or one
 * with an explicit `.`/`..` segment. Such a token says "this directory, as
 * the filesystem has it", the way pi's TUI lists it, so `./src/` shows what
 * is on disk where `src/` shows the index. A backslash separates only inside
 * a Windows-style path: elsewhere `..\x` is one file name.
 */
export function isOutsideCwdPathQuery(query: string): boolean {
  if (query === "~" || query.startsWith("~/")) return true;
  if (query.startsWith("/") || isWindowsPathSyntax(query)) return true;
  return DOT_SEGMENT_RE.test(query);
}

/** A backslash separates only inside a Windows-style path. */
export function lastPathSeparator(value: string): number {
  const slash = value.lastIndexOf("/");
  return isWindowsPathSyntax(value) ? Math.max(slash, value.lastIndexOf("\\")) : slash;
}

export interface AtPathPrefix {
  /** Prefix every entry is displayed under, separator included. */
  displayBase: string;
  /** The part of the last segment already typed. */
  namePrefix: string;
}

/**
 * Splits a typed @ path into the prefix its entries are displayed under and
 * the part of its last segment already typed: "~/Dev/ap" displays under
 * "~/Dev/" what starts with "ap". "~", "." and ".." name a directory of their
 * own. Null for a token without a directory part ("src"), which is a query
 * for the index instead.
 */
export function splitAtPath(raw: string): AtPathPrefix | null {
  if (raw === "~") return { displayBase: "~/", namePrefix: "" };
  if (raw === ".") return { displayBase: "./", namePrefix: "" };
  if (raw === "..") return { displayBase: "../", namePrefix: "" };

  const separator = lastPathSeparator(raw);
  if (separator < 0) return null;
  return { displayBase: raw.slice(0, separator + 1), namePrefix: raw.slice(separator + 1) };
}
