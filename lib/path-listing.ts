import { readdir } from "fs/promises";
import { homedir } from "os";
import path from "path";
import { splitAtPath, type AtPathPrefix } from "./at-path";
import { resolveDirentIsDirectory } from "./file-dirent";
import type { FileIndexEntry, PathListingResponse } from "./file-fuzzy";
import { isAlwaysHiddenEntry } from "./file-tree-visibility";

/** Entries one completion lists; a larger directory narrows as more is typed. */
export const PATH_LISTING_LIMIT = 200;

export interface AtPath extends AtPathPrefix {
  /** The directory whose entries are listed. */
  directory: string;
}

/**
 * Splits a typed @ path into the directory to list and the part of its last
 * segment already typed: "~/Dev/ap" lists ~/Dev for entries starting with
 * "ap". "~", "." and ".." name a directory of their own. Null for a token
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
    ? path.resolve(homedir(), displayBase.slice(2))
    : path.resolve(cwd, displayBase);
  return { displayBase, directory, namePrefix };
}

/**
 * One directory's entries for the @ menu, displayed under the typed prefix,
 * folders first. Names only: a listed file is still read through /api/files
 * and its roots. `.git` and `.DS_Store` stay out; nothing else does, since
 * the user named the directory and the TUI lists it the same way.
 */
export async function listAtPath(cwd: string, raw: string): Promise<PathListingResponse> {
  const atPath = parseAtPath(cwd, raw);
  if (!atPath) return { entries: [], truncated: false };

  const { displayBase, directory, namePrefix } = atPath;
  const dirents = await readdir(directory, { withFileTypes: true });
  const prefix = namePrefix.toLowerCase();
  const entries: FileIndexEntry[] = [];
  for (const dirent of dirents) {
    if (isAlwaysHiddenEntry(dirent.name)) continue;
    if (prefix && !dirent.name.toLowerCase().startsWith(prefix)) continue;
    // A symlink to a directory lists as one; a broken one as neither.
    const isDir = resolveDirentIsDirectory(dirent, path.join(directory, dirent.name));
    if (isDir === null) continue;
    entries.push({ path: `${displayBase}${dirent.name}`, isDir });
  }
  entries.sort((left, right) => (
    left.isDir === right.isDir ? left.path.localeCompare(right.path) : left.isDir ? -1 : 1
  ));
  return entries.length > PATH_LISTING_LIMIT
    ? { entries: entries.slice(0, PATH_LISTING_LIMIT), truncated: true }
    : { entries, truncated: false };
}
