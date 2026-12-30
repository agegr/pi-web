import { mkdir, readdir, realpath, stat } from "fs/promises";
import path from "path";
import { runtimeHome } from "./runtime-home";
import { compareFileNames } from "./search-tree";

export interface BrowsableDirectory {
  name: string;
  path: string;
}

export function shouldShowWindowsDrivePicker(
  directory?: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "win32" && !directory;
}

export function getBrowseStartDirectory(directory?: string): string {
  return directory || runtimeHome();
}

export function getWindowsDriveCandidates(): BrowsableDirectory[] {
  return "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) => ({
    name: `${letter}:`,
    path: `${letter}:\\`,
  }));
}

const DRIVE_CACHE_MS = 5_000;
let driveCache: { drives: BrowsableDirectory[]; expires: number } | undefined;
let driveScan: Promise<BrowsableDirectory[]> | undefined;

export async function listWindowsDrives(): Promise<BrowsableDirectory[]> {
  if (driveCache && Date.now() < driveCache.expires) return driveCache.drives;
  if (driveScan) return driveScan;
  driveScan = scanWindowsDrives();
  try {
    const drives = await driveScan;
    driveCache = { drives, expires: Date.now() + DRIVE_CACHE_MS };
    return drives;
  } finally {
    driveScan = undefined;
  }
}

async function scanWindowsDrives(): Promise<BrowsableDirectory[]> {
  const candidates = await Promise.all(getWindowsDriveCandidates().map(async (drive) => {
    try {
      const driveStat = await stat(drive.path);
      return driveStat.isDirectory() ? drive : null;
    } catch {
      return null;
    }
  }));

  return candidates.filter((drive): drive is BrowsableDirectory => drive !== null);
}

/** `~/x`, and on Windows also `~\x`, names x in the home folder. */
export function isHomeRelative(directory: string, platform: NodeJS.Platform = process.platform): boolean {
  return directory.startsWith("~/") || (platform === "win32" && directory.startsWith("~\\"));
}

export function normalizeDirectory(typed: string): string {
  // Explorer's "Copy as path" puts the path in quotes.
  const directory = typed.replace(/^"(.+)"$/, "$1");
  if (directory === "~") return runtimeHome();
  if (isHomeRelative(directory)) return path.resolve(runtimeHome(), directory.slice(2));
  return path.resolve(directory);
}

export function getParentDirectory(directory: string): string | null {
  const pathApi = /^[a-zA-Z]:[\\/]/.test(directory) || directory.startsWith("\\\\")
    ? path.win32
    : path.posix;
  const normalized = pathApi.normalize(directory);
  const parent = pathApi.dirname(normalized);
  return parent === normalized ? null : parent;
}

export async function resolveDirectory(directory: string): Promise<string> {
  return realpath(normalizeDirectory(directory));
}

export function isValidDirectoryName(name: string): boolean {
  return Boolean(name) && name !== "." && name !== ".." && !/[\\/\0]/.test(name);
}

export async function createDirectory(parentDirectory: string, name: string): Promise<string> {
  const directoryName = name.trim();
  if (!isValidDirectoryName(directoryName)) {
    throw new Error("Directory name must be a single folder name");
  }

  const resolvedParent = await resolveDirectory(parentDirectory);
  const parentStat = await stat(resolvedParent);
  if (!parentStat.isDirectory()) throw new Error("Parent path is not a directory");

  const createdPath = path.join(resolvedParent, directoryName);
  await mkdir(createdPath);
  return realpath(createdPath);
}

export async function listDirectories(directory: string): Promise<BrowsableDirectory[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const directories: BrowsableDirectory[] = [];
  const links: BrowsableDirectory[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) {
      directories.push({ name: entry.name, path: path.join(directory, entry.name) });
    } else if (entry.isSymbolicLink()) {
      links.push({ name: entry.name, path: path.join(directory, entry.name) });
    }
  }

  // stat follows links. Bound outstanding reads even for link-heavy folders.
  async function checkLinks() {
    for (let link = links.pop(); link; link = links.pop()) {
      try {
        if ((await stat(link.path)).isDirectory()) directories.push(link);
      } catch {
        // Skip broken or inaccessible links.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, links.length) }, checkLinks));

  // Hidden folders last: a home folder has dozens, and the projects stood below them all.
  const isHidden = (entry: BrowsableDirectory) => Number(entry.name.startsWith("."));
  return directories.sort((left, right) => isHidden(left) - isHidden(right) || compareFileNames(left.name, right.name));
}
