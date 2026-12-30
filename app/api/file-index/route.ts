import { NextRequest, NextResponse } from "next/server";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import {
  getAllowedFileRoots,
  isExistingFilePathAllowed,
  isFilePathAllowed,
  isWindowsAbsolutePath,
} from "@/lib/file-access";
import { readOnlyGitEnvironment } from "@/lib/git-environment";
import { buildEntriesFromFiles, filterFileEntries, type FileIndexEntry } from "@/lib/file-fuzzy";
import { isHiddenOutsideGit } from "@/lib/file-tree-visibility";
import { getRemoteRuntime, getRemoteStateWithStatus } from "@/lib/remote-connection";
import { canonicalRemotePath, isWithinRoot, resolveRemoteRoot } from "@/lib/remote-paths";

const REMOTE_MAX_FILES = 5000;
const REMOTE_MAX_DEPTH = 8;

async function listRemoteWithWalk(runtime: NonNullable<Awaited<ReturnType<typeof getRemoteRuntime>>>, cwd: string): Promise<FileListing> {
  const files: string[] = [];
  let level: Array<{ abs: string; rel: string }> = [{ abs: cwd, rel: "" }];
  for (let depth = 0; level.length > 0; depth++) {
    const next: typeof level = [];
    for (let start = 0; start < level.length; start += 4) {
      const batch = level.slice(start, start + 4);
      const listings = await Promise.all(batch.map(({ abs }) => runtime.client.readdir(abs).catch(() => [])));
      for (const [index, { abs, rel }] of batch.entries()) {
        for (const entry of listings[index]) {
          if (isHiddenOutsideGit(entry.name)) continue;
          const childRel = rel ? `${rel}/${entry.name}` : entry.name;
          if (entry.stat.isDirectory) {
            if (depth + 1 <= REMOTE_MAX_DEPTH) next.push({ abs: path.posix.join(abs, entry.name), rel: childRel });
          } else if (entry.stat.isFile || entry.stat.isSymbolicLink) {
            if (files.length >= REMOTE_MAX_FILES) return { files, hardTruncated: true };
            files.push(childRel);
          }
        }
      }
    }
    level = next;
  }
  return { files, hardTruncated: false };
}

async function remoteFileIndex(req: NextRequest, cwd: string, query: string, sessionId: string) {
  const runtime = await getRemoteRuntime(sessionId);
  if (!runtime) return NextResponse.json({ error: "Remote is disconnected" }, { status: 409 });
  const normalizedCwd = path.posix.normalize(cwd.replace(/\\/g, "/"));
  const { canonicalRoot } = await resolveRemoteRoot(runtime);
  const canonicalCwd = await canonicalRemotePath(runtime.client, normalizedCwd);
  if (!isWithinRoot(canonicalCwd, canonicalRoot)) return NextResponse.json({ error: "Access denied" }, { status: 403 });
  let stat;
  try {
    stat = await runtime.client.stat(normalizedCwd);
  } catch {
    return NextResponse.json({ error: "Directory not found" }, { status: 404 });
  }
  if (!stat.isDirectory) return NextResponse.json({ error: "Not a directory" }, { status: 400 });
  const cacheKey = `remote:${sessionId}:${normalizedCwd}`;
  const cache = getIndexCache();
  let cached = cache.get(cacheKey);
  if (!cached || cached.expiresAt <= Date.now()) {
    const listing = await listRemoteWithWalk(runtime, normalizedCwd);
    const now = Date.now();
    if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
    cached = { listing, expiresAt: now + CACHE_TTL_MS };
    cache.set(cacheKey, cached);
  }
  if (query) {
    cached.entries ??= buildEntriesFromFiles(cached.listing.files);
    return NextResponse.json({ matches: filterFileEntries(cached.entries, query) });
  }
  const { files, hardTruncated } = cached.listing;
  return NextResponse.json({ files: files.slice(0, MAX_FILES), truncated: hardTruncated || files.length > MAX_FILES });
}

const execFileAsync = promisify(execFile);

/** Cap on the plain (no-query) response used as the client-side index */
const MAX_FILES = 5000;
/** Hard caps on the full in-memory listing that ?q= searches against */
const GIT_HARD_CAP = 200_000;
const WALK_HARD_CAP = 50_000;
const MAX_WALK_DEPTH = 8;
// libuv's default thread pool: more reads only queue in front of the server's other fs work.
const WALK_READ_CONCURRENCY = 4;
const MAX_QUERY_LENGTH = 500;
const CACHE_TTL_MS = 10_000;
const CACHE_MAX_ENTRIES = 20;

interface FileListing {
  /** Full listing up to the hard cap (not the client cap) */
  files: string[];
  /** True when even the hard cap was exceeded */
  hardTruncated: boolean;
}

interface CacheEntry {
  listing: FileListing;
  /** Derived lazily on the first ?q= search against this listing */
  entries?: FileIndexEntry[];
  expiresAt: number;
}

// Per-cwd cache on globalThis so it survives Next.js hot-reload; the @ menu
// re-requests on every open and searches on every keystroke, so listings must
// not be recomputed within a short window.
declare global {
  var __piFileIndexCache: Map<string, CacheEntry> | undefined;
}

function getIndexCache(): Map<string, CacheEntry> {
  if (!globalThis.__piFileIndexCache) globalThis.__piFileIndexCache = new Map();
  return globalThis.__piFileIndexCache;
}

async function gitOutput(cwd: string, args: string[], timeout = 10_000): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: readOnlyGitEnvironment(),
  });
  return stdout;
}

const STATUS_TIMEOUT_MS = 1_500;
const STATUS_RETRY_MS = 10 * 60_000;
/** When `git status` last failed or ran out of time, by cwd. */
const statusFailedAt = new Map<string, number>();

/**
 * The untracked files, then the tracked ones, as one `ls-files` prints them. Git for Windows
 * caches directory reads for `status` but not for `ls-files --others`, which takes 3 to 4 times
 * as long there (2.2 s in a checkout of Node.js). But `status` also reads every tracked file whose
 * times differ from the index (a copied or restored checkout: 10 s there), and again each time, as
 * a read-only git does not write the index back. So it gets little time, and then a rest.
 */
async function listGitPaths(cwd: string): Promise<string[]> {
  const listInOne = async () => (await gitOutput(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])).split("\0");
  const failedAt = statusFailedAt.get(cwd);
  if (process.platform !== "win32" || (failedAt !== undefined && Date.now() - failedAt < STATUS_RETRY_MS)) return listInOne();
  const [tracked, status, prefix] = await Promise.all([
    gitOutput(cwd, ["ls-files", "--cached", "-z"]),
    gitOutput(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all", "--no-renames", "--", "."], STATUS_TIMEOUT_MS).catch(() => null),
    gitOutput(cwd, ["rev-parse", "--show-prefix"]),
  ]);
  if (status === null) {
    statusFailedAt.set(cwd, Date.now());
    return listInOne();
  }
  statusFailedAt.delete(cwd);
  // status names paths from the repository's root.
  const start = "?? ".length + prefix.replace(/\n$/, "").length;
  const untracked = status.split("\0").filter((entry) => entry.startsWith("?? ")).map((entry) => entry.slice(start));
  return [...untracked, ...tracked.split("\0")];
}

async function listWithGit(cwd: string): Promise<FileListing | null> {
  try {
    // --cached lists a path once per index stage, so a file in a merge conflict
    // would show two or three times.
    const all = [...new Set((await listGitPaths(cwd)).filter(Boolean))];
    if (all.length > GIT_HARD_CAP) {
      return { files: all.slice(0, GIT_HARD_CAP), hardTruncated: true };
    }
    return { files: all, hardTruncated: false };
  } catch {
    // Not a git repo (or git unavailable) — caller falls back to readdir walk.
    return null;
  }
}

// Async: a synchronous walk of a large folder held the server's event loop, every chat stream
// with it, until it was done. The folders of one level are read a few at a time and their entries
// taken in order, so the listing and where a cap cuts it are those of reading one by one.
async function listWithWalk(cwd: string): Promise<FileListing> {
  const files: string[] = [];
  // BFS so shallow files win when the cap truncates the listing.
  let level: Array<{ abs: string; rel: string }> = [{ abs: cwd, rel: "" }];
  for (let depth = 0; level.length > 0; depth++) {
    const next: typeof level = [];
    for (let start = 0; start < level.length; start += WALK_READ_CONCURRENCY) {
      const batch = level.slice(start, start + WALK_READ_CONCURRENCY);
      const listings = await Promise.all(batch.map(({ abs }) => (
        fs.promises.readdir(abs, { withFileTypes: true }).catch((): fs.Dirent[] => [])
      )));
      for (const [index, { abs, rel }] of batch.entries()) {
        for (const d of listings[index]) {
          // The file tree's name list, only for this non-git fallback. Git repos
          // rely on .gitignore instead (matches the TUI's fd behavior).
          if (isHiddenOutsideGit(d.name)) continue;
          const childRel = rel ? `${rel}/${d.name}` : d.name;
          if (d.isDirectory()) {
            if (depth + 1 <= MAX_WALK_DEPTH) next.push({ abs: path.join(abs, d.name), rel: childRel });
          } else if (d.isFile() || d.isSymbolicLink()) {
            if (files.length >= WALK_HARD_CAP) return { files, hardTruncated: true };
            files.push(childRel);
          }
        }
      }
    }
    level = next;
  }
  return { files, hardTruncated: false };
}

/** Listings being read, by cwd: each letter typed after an `@` asks for one, and a large folder's outlasts several. */
const pendingListings = new Map<string, Promise<FileListing>>();

function readListing(cwd: string): Promise<FileListing> {
  const pending = pendingListings.get(cwd);
  if (pending) return pending;
  const listing = listWithGit(cwd)
    .then((listed) => listed ?? listWithWalk(cwd))
    .finally(() => pendingListings.delete(cwd));
  pendingListings.set(cwd, listing);
  return listing;
}

// GET /api/file-index?cwd=/abs/path[&q=query]
// Without q: { files: string[] (relative to cwd, capped at MAX_FILES),
// truncated: boolean } — the client-side index for local filtering.
// With q: { matches: { path, isDir }[] } — ranked against the FULL listing so
// repos larger than MAX_FILES still find deep files (cap applied after
// matching, like the TUI passing the query to fd).
// Guarded by the same allow-list as /api/files.
export async function GET(req: NextRequest) {
  try {
    const cwd = req.nextUrl.searchParams.get("cwd") ?? "";
    if (!cwd || (!cwd.startsWith("/") && !isWindowsAbsolutePath(cwd))) {
      return NextResponse.json({ error: "cwd must be an absolute path" }, { status: 400 });
    }
    const query = req.nextUrl.searchParams.get("q")?.slice(0, MAX_QUERY_LENGTH) ?? "";

    const sessionId = req.nextUrl.searchParams.get("sessionId");
    if (sessionId && (await getRemoteStateWithStatus(sessionId)).connected) return await remoteFileIndex(req, cwd, query, sessionId);

    const allowedRoots = await getAllowedFileRoots();
    if (!isFilePathAllowed(cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(cwd);
    } catch {
      return NextResponse.json({ error: "Directory not found" }, { status: 404 });
    }
    if (!stat.isDirectory()) {
      return NextResponse.json({ error: "Not a directory" }, { status: 400 });
    }
    if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const cache = getIndexCache();
    let cached = cache.get(cwd);
    if (!cached || cached.expiresAt <= Date.now()) {
      const listing = await readListing(cwd);
      // From when the listing is done: a walk may take longer than an entry is kept.
      const now = Date.now();
      for (const [key, entry] of cache) {
        if (entry.expiresAt <= now) cache.delete(key);
      }
      if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
      cached = { listing, expiresAt: now + CACHE_TTL_MS };
      cache.set(cwd, cached);
    }

    if (query) {
      cached.entries ??= buildEntriesFromFiles(cached.listing.files);
      return NextResponse.json({ matches: filterFileEntries(cached.entries, query) });
    }

    const { files, hardTruncated } = cached.listing;
    return NextResponse.json({
      files: files.slice(0, MAX_FILES),
      truncated: hardTruncated || files.length > MAX_FILES,
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
