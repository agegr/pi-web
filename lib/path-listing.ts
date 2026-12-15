import { readdir } from "fs/promises";
import path from "path";
import { runtimeHome } from "./runtime-home";
import { splitAtPath, type AtPathPrefix } from "./at-path";
import { resolveDirentIsDirectory } from "./file-dirent";
import { filterPathEntries, type FileIndexEntry, type PathListingResponse } from "./file-fuzzy";
import { isAlwaysHiddenEntry } from "./file-tree-visibility";

/** Matches one completion lists; a broader directory narrows as more is typed. */
export const PATH_LISTING_LIMIT = 200;

export interface AtPath extends AtPathPrefix {
  /** The directory whose entries are listed. */
  directory: string;
}

/**
 * Splits a typed @ path into the directory to list and the part of its last
 * segment already typed: "~/Dev/ap" lists ~/Dev for entries matching "ap".
 * "~", "." and ".." name a directory of their own. Null for a token
 * without a directory part.
 *
 * A Windows-looking prefix is absolute on Windows only; elsewhere it names a
 * child of the cwd, which is what it is there.
 */
export function parseAtPath(cwd: string, raw: string): AtPath | null {
  const prefix = splitAtPath(raw);
  if (!prefix) return null;

  const { displayBase, namePrefix } = prefix;
  const directory = displayBase.startsWith("~/")
    ? path.resolve(runtimeHome(), displayBase.slice(2))
    : path.resolve(cwd, displayBase);
  return { displayBase, directory, namePrefix };
}

/**
 * One directory's entries for the @ menu, displayed under the typed prefix,
 * matched by name against the segment begun and ordered folders first. Names
 * only: a listed file is still read through /api/files and its roots. `.git`
 * and `.DS_Store` stay out; nothing else does, since the user named the
 * directory and the TUI lists it the same way. The cap counts matches, so a
 * long directory still answers the rows the segment narrows to.
 */
export async function listAtPath(cwd: string, raw: string): Promise<PathListingResponse> {
  const atPath = parseAtPath(cwd, raw);
  if (!atPath) return { entries: [], truncated: false };

  const { displayBase, directory, namePrefix } = atPath;
  const dirents = await readdir(directory, { withFileTypes: true });
  const entries: FileIndexEntry[] = [];
  for (const dirent of dirents) {
    if (isAlwaysHiddenEntry(dirent.name)) continue;
    // A symlink to a directory lists as one; a broken one as neither.
    const isDir = resolveDirentIsDirectory(dirent, path.join(directory, dirent.name));
    if (isDir === null) continue;
    entries.push({ path: `${displayBase}${dirent.name}`, isDir });
  }
  const matched = filterPathEntries(entries, displayBase, namePrefix);
  return matched.length > PATH_LISTING_LIMIT
    ? { entries: matched.slice(0, PATH_LISTING_LIMIT), truncated: true }
    : { entries: matched, truncated: false };
}
