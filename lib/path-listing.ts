import { readdir } from "fs/promises";
import { homedir } from "os";
import path from "path";
import { resolveDirentIsDirectory } from "./file-dirent";
import { isAlwaysHiddenEntry } from "./file-tree-visibility";
import type { FileIndexEntry } from "./file-fuzzy";

/** Entries one completion lists; a large directory narrows as more is typed. */
export const PATH_LISTING_LIMIT = 200;

const WINDOWS_ABSOLUTE_RE = /^[a-zA-Z]:[\\/]/;
const UNC_RE = /^\\\\/;

function isWindowsPath(value: string): boolean {
  return WINDOWS_ABSOLUTE_RE.test(value) || UNC_RE.test(value);
}

/** A backslash separates only inside a Windows-style path. */
function lastSeparator(value: string): number {
  const slash = value.lastIndexOf("/");
  return isWindowsPath(value) ? Math.max(slash, value.lastIndexOf("\\")) : slash;
}

export interface AtPath {
  /** Prefix every entry is displayed under, separator included. */
  displayBase: string;
  /** The directory whose entries are listed. */
  directory: string;
  /** The part of the last segment already typed. */
  namePrefix: string;
}

/**
 * Splits a typed @ path into the directory to list and the part of its last
 * segment already typed: "~/Dev/ap" lists ~/Dev for entries starting with
 * "ap". "~", "." and ".." name a directory of their own.
 */
export function parseAtPath(cwd: string, raw: string): AtPath | null {
  if (raw === "~") return { displayBase: "~/", directory: homedir(), namePrefix: "" };
  if (raw === ".") return { displayBase: "./", directory: cwd, namePrefix: "" };
  if (raw === "..") return { displayBase: "../", directory: path.dirname(cwd), namePrefix: "" };

  const separator = lastSeparator(raw);
  if (separator < 0) return null;
  const displayBase = raw.slice(0, separator + 1);
  const namePrefix = raw.slice(separator + 1);
  const directory = displayBase.startsWith("~/")
    ? path.resolve(homedir(), displayBase.slice(2))
    : path.resolve(cwd, displayBase);
  return { displayBase, directory, namePrefix };
}

/**
 * One directory's entries for the @ menu, displayed under the typed prefix.
 * Names only: a listed file is still read through /api/files and its roots.
 */
export async function listAtPath(cwd: string, raw: string): Promise<FileIndexEntry[]> {
  const atPath = parseAtPath(cwd, raw);
  if (!atPath) return [];

  const { displayBase, directory, namePrefix } = atPath;
  const dirents = await readdir(directory, { withFileTypes: true });
  const prefix = namePrefix.toLowerCase();
  const entries: FileIndexEntry[] = [];
  for (const dirent of dirents) {
    if (isAlwaysHiddenEntry(dirent.name)) continue;
    if (prefix && !dirent.name.toLowerCase().startsWith(prefix)) continue;
    const isDir = resolveDirentIsDirectory(dirent, path.join(directory, dirent.name));
    if (isDir === null) continue;
    entries.push({ path: `${displayBase}${dirent.name}`, isDir });
  }
  entries.sort((left, right) => (
    left.isDir === right.isDir ? left.path.localeCompare(right.path) : left.isDir ? -1 : 1
  ));
  return entries.slice(0, PATH_LISTING_LIMIT);
}
