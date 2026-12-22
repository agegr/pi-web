import { execFile } from "child_process";
import fs from "fs";
import path from "path";
import { promisify } from "util";
import { TEXT_PREVIEW_MAX_BYTES } from "./file-types";
import type {
  GitFileDiffResponse,
  GitFileStatus,
  GitStatusResponse,
} from "./git-types";
import {
  classifyGitStatus,
  parseGitPorcelainV1,
  type GitPorcelainEntry,
} from "./git-status";
import { readOnlyGitEnvironment } from "./git-environment";
import { resolveExistingPath } from "./paths";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 10_000;
const GIT_STATUS_MAX_BUFFER = 8 * 1024 * 1024;
// A diff is bounded by its own output, never by the size of the file it describes.
// A 1 MiB patch is already far past what the viewer can usefully render.
const GIT_DIFF_MAX_BYTES = 1024 * 1024;

/** What one git child gets: a bigger buffer, and the request whose abort kills it. */
interface GitRunOptions {
  maxBuffer?: number;
  signal?: AbortSignal;
}

// `git diff` refreshes the index's stat cache under `.git/index.lock` once it met a
// file whose stat changed but whose content did not, and `GIT_OPTIONAL_LOCKS=0`
// does not stop that: these diffs only read.
const READ_ONLY_GIT_CONFIG = ["-c", "diff.autoRefreshIndex=false"];

async function git(
  cwd: string,
  args: string[],
  { maxBuffer = GIT_STATUS_MAX_BUFFER, signal }: GitRunOptions = {},
): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...READ_ONLY_GIT_CONFIG, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer,
    env: readOnlyGitEnvironment(),
    signal,
  });
  return stdout;
}

async function findRepositoryRoot(cwd: string, signal?: AbortSignal): Promise<string | null> {
  try {
    return (await git(cwd, ["rev-parse", "--show-toplevel"], { signal })).replace(/\r?\n$/, "") || null;
  } catch {
    return null;
  }
}

function isWithinPath(parent: string, target: string): boolean {
  return isRelativeWithin(path.relative(path.resolve(parent), path.resolve(target)));
}

/** Whether a `path.relative()` answer stays inside the folder it was taken from. */
function isRelativeWithin(relative: string): boolean {
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function toGitPath(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

async function readStatusEntries(
  repositoryRoot: string,
  gitConfig: readonly string[] = [],
  { pathspec, signal }: { pathspec?: string; signal?: AbortSignal } = {},
): Promise<GitPorcelainEntry[]> {
  const output = await git(repositoryRoot, [
    ...gitConfig,
    ...(pathspec === undefined ? [] : ["--literal-pathspecs"]),
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    ...(pathspec === undefined ? [] : ["--", pathspec]),
  ], { signal });
  return parseGitPorcelainV1(output);
}

/**
 * The path a staged rename came from. A status limited to the new name filters the old
 * one out before rename detection, so the rename reads as an addition there; the index
 * against HEAD still pairs them, and reading it stats no file in the work tree.
 */
async function readStagedRenameSource(
  repositoryRoot: string,
  relativePath: string,
  gitConfig: readonly string[],
): Promise<string | undefined> {
  try {
    const records = (await git(repositoryRoot, [
      ...gitConfig,
      "diff",
      "--cached",
      "--no-ext-diff",
      "-M",
      "--name-status",
      "-z",
      "HEAD",
    ])).split("\0");
    // `-z` writes each change as its status, then one path, or two for a rename or copy.
    for (let i = 0; i < records.length && records[i];) {
      const status = records[i];
      if (status.startsWith("R") || status.startsWith("C")) {
        if (status.startsWith("R") && records[i + 2] === relativePath) return records[i + 1];
        i += 3;
      } else {
        i += 2;
      }
    }
  } catch {
    // An unborn HEAD has nothing to rename from.
  }
  return undefined;
}

/** Whether the repository has no commit yet: `git rev-parse` then finds no HEAD and exits with 1. */
async function isUnbornHead(repositoryRoot: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await git(repositoryRoot, ["rev-parse", "--verify", "--quiet", "HEAD"], { signal });
    return false;
  } catch (error) {
    return (error as { code?: unknown }).code === 1;
  }
}

/** The tracked files' lines changed since HEAD; null when there is no commit to compare with. */
async function readTrackedLineStats(
  repositoryRoot: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<{ additions: number; deletions: number } | null> {
  const relativeCwd = toGitPath(path.relative(repositoryRoot, cwd));
  const pathspec = relativeCwd || ".";
  try {
    const output = await git(repositoryRoot, [
      "--literal-pathspecs",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--numstat",
      "HEAD",
      "--",
      pathspec,
    ], { signal });
    let additions = 0;
    let deletions = 0;
    for (const line of output.split(/\r?\n/)) {
      if (!line) continue;
      const [added, deleted] = line.split("\t", 2);
      const addedCount = Number(added);
      const deletedCount = Number(deleted);
      if (Number.isInteger(addedCount)) additions += addedCount;
      if (Number.isInteger(deletedCount)) deletions += deletedCount;
    }
    return { additions, deletions };
  } catch {
    return await isUnbornHead(repositoryRoot, signal) ? null : { additions: 0, deletions: 0 };
  }
}

const STATUS_ENTRIES_PER_TURN = 1000;
// libuv's default thread pool: more reads only queue in front of the server's other fs work.
const UNTRACKED_READ_CONCURRENCY = 4;
const UNTRACKED_READ_CHUNK_BYTES = 64 * 1024;
const NEWLINE = 0x0a;

/**
 * A new text file's lines as a new-file diff counts them: one per "\n", plus
 * one for a last line without it. Empty, binary (a NUL byte), larger than the text
 * preview, and anything but a regular file count 0. Read in chunks into `buffer`,
 * up to the size lstat reported, as readFileSync read up to the size it found.
 */
async function countNewFileLines(filePath: string, buffer: Buffer): Promise<number> {
  try {
    const stat = await fs.promises.lstat(filePath);
    if (!stat.isFile() || stat.size > TEXT_PREVIEW_MAX_BYTES || stat.size === 0) return 0;
    const handle = await fs.promises.open(filePath, "r");
    try {
      let total = 0;
      let newlines = 0;
      let lastByte = -1;
      while (total < stat.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - total), null);
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        if (hasNullByte(chunk)) return 0;
        for (let index = chunk.indexOf(NEWLINE); index !== -1; index = chunk.indexOf(NEWLINE, index + 1)) newlines++;
        lastByte = chunk[bytesRead - 1];
        total += bytesRead;
      }
      if (total === 0) return 0;
      return lastByte === NEWLINE ? newlines : newlines + 1;
    } finally {
      await handle.close();
    }
  } catch {
    return 0;
  }
}

// Async and a few files at a time: tens of thousands of untracked files read
// synchronously held the server's event loop, every stream and request, for
// seconds (#1584). Same counts, no cache. Stops when the request is gone.
async function countNewLines(filePaths: readonly string[], signal?: AbortSignal): Promise<number> {
  let next = 0;
  let total = 0;
  const worker = async () => {
    const buffer = Buffer.allocUnsafe(UNTRACKED_READ_CHUNK_BYTES);
    while (next < filePaths.length && !signal?.aborted) {
      const lines = await countNewFileLines(filePaths[next++], buffer);
      total += lines;
    }
  };
  await Promise.all(Array.from({ length: Math.min(UNTRACKED_READ_CONCURRENCY, filePaths.length) }, worker));
  return total;
}

/** `signal`: the request's; once it aborts the scan stops and this throws. */
export async function getGitStatus(cwd: string, signal?: AbortSignal): Promise<GitStatusResponse> {
  const repositoryRoot = await findRepositoryRoot(cwd, signal);
  // A replaced request has already killed this scan's git children: it reports
  // itself aborted, not the "not a repository" a killed rev-parse falls back to.
  signal?.throwIfAborted();
  if (!repositoryRoot) {
    return {
      isGitRepository: false,
      repositoryRoot: null,
      files: [],
      additions: 0,
      deletions: 0,
    };
  }

  // Git names the repository by its real path, while the cwd may reach it through a
  // link (`/tmp` and `/var/folders/…` are links on macOS): compare real paths, and
  // report each file under the cwd as given, the way the file tree lists it.
  const realRoot = resolveExistingPath(repositoryRoot);
  const realCwd = resolveExistingPath(cwd);
  const [entries, trackedLineStats] = await Promise.all([
    readStatusEntries(repositoryRoot, [], { signal }),
    readTrackedLineStats(realRoot, realCwd, signal),
  ]);
  // The rejected commands above are how a replaced refresh ends, and there is no
  // listing to report for it.
  signal?.throwIfAborted();
  const files: GitFileStatus[] = [];
  for (let index = 0; index < entries.length; index++) {
    // Tens of thousands of paths take long enough to stall the server on their own.
    if (index > 0 && index % STATUS_ENTRIES_PER_TURN === 0) {
      await yieldToEventLoop();
      signal?.throwIfAborted();
    }
    const entry = entries[index];
    const relative = path.relative(realCwd, path.resolve(realRoot, entry.path));
    if (!isRelativeWithin(relative)) continue;
    files.push({
      filePath: path.join(cwd, relative),
      ...classifyGitStatus(entry),
      indexStatus: entry.indexStatus,
      worktreeStatus: entry.worktreeStatus,
    });
  }
  // Before the first commit every file is new, staged ones too.
  const newFileAdditions = await countNewLines(
    files.flatMap((file) => (file.status === "untracked" || !trackedLineStats ? [file.filePath] : [])),
    signal,
  );
  signal?.throwIfAborted();

  return {
    isGitRepository: true,
    repositoryRoot,
    files,
    additions: (trackedLineStats?.additions ?? 0) + newFileAdditions,
    deletions: trackedLineStats?.deletions ?? 0,
  };
}

function hasNullByte(content: Buffer): boolean {
  return content.includes(0);
}

function createAddedFilePatch(gitPath: string, content: string): string {
  if (content.length === 0) return "";
  const hasTrailingNewline = content.endsWith("\n");
  const lines = content.split("\n");
  if (hasTrailingNewline) lines.pop();
  const body = lines.map((line) => `+${line}`).join("\n");
  const noNewlineMarker = !hasTrailingNewline && lines.length > 0
    ? "\n\\ No newline at end of file"
    : "";
  return [
    `diff --git a/${gitPath} b/${gitPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${gitPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    `${body}${noNewlineMarker}`,
  ].join("\n");
}

async function createTrackedFilePatch(
  repositoryRoot: string,
  relativePath: string,
  originalPath?: string,
  gitConfig: readonly string[] = [],
): Promise<string | null> {
  const paths = originalPath && originalPath !== relativePath
    ? [originalPath, relativePath]
    : [relativePath];
  try {
    return await git(repositoryRoot, [
      ...gitConfig,
      "--literal-pathspecs",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--unified=3",
      "HEAD",
      "--",
      ...paths,
    ], { maxBuffer: GIT_DIFF_MAX_BYTES });
  } catch {
    return null;
  }
}

// The file's own repository, not the cwd's: a session may start in a plain folder
// holding several repositories. A deleted file's folder may be gone too, so start
// from its nearest existing ancestor; fall back to the cwd.
async function findFileRepositoryRoot(cwd: string, filePath: string): Promise<string | null> {
  let directory = path.dirname(path.resolve(filePath));
  while (!fs.existsSync(directory)) {
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return (await findRepositoryRoot(directory)) ?? (await findRepositoryRoot(cwd));
}

/** Whether HEAD holds a blob at this path; a missing path or a failed git command holds none. */
async function hasHeadBlob(
  repositoryRoot: string,
  gitPath: string,
  gitConfig: readonly string[],
): Promise<boolean> {
  try {
    const type = await git(repositoryRoot, [...gitConfig, "cat-file", "-t", `HEAD:${gitPath}`]);
    return type.trim() === "blob";
  } catch {
    return false;
  }
}

export async function getGitFileDiff(cwd: string, filePath: string): Promise<GitFileDiffResponse> {
  const repositoryRoot = await findFileRepositoryRoot(cwd, filePath);
  if (!repositoryRoot) return { supported: false };
  // Git names the repository by its real path, while the file and the cwd may be named
  // through a link: compare real paths. A file whose real path leaves the repository
  // stays out; the route has already checked that real path against the allowed roots.
  const realRoot = resolveExistingPath(repositoryRoot);
  const realFilePath = resolveExistingPath(filePath);
  if (!isWithinPath(realRoot, realFilePath)) return { supported: false };
  // Reading the index runs a repository-configured fsmonitor hook. Opening a
  // file in another checkout (one nested in the cwd, say) must not run its hook,
  // as expanding that folder in the file tree does not (lib/file-tree-visibility.ts);
  // the cwd's own repository keeps its fsmonitor.
  const gitConfig = isWithinPath(realRoot, resolveExistingPath(cwd)) ? [] : ["-c", "core.fsmonitor=false"];

  const resolvedFilePath = path.resolve(filePath);
  const relativePath = toGitPath(path.relative(realRoot, realFilePath));
  // Only this path's status: a whole-repository status stats every tracked file, which on
  // a slow mount (a Windows folder through WSL) is seconds for one click.
  const entries = await readStatusEntries(repositoryRoot, gitConfig, { pathspec: relativePath });
  let entry = entries.find((candidate) => candidate.path === relativePath);
  if (!entry) return { supported: false };
  if (entry.indexStatus === "A") {
    const originalPath = await readStagedRenameSource(repositoryRoot, relativePath, gitConfig);
    if (originalPath) entry = { ...entry, indexStatus: "R", originalPath };
  }

  const { status } = classifyGitStatus(entry);
  if (status === "deleted") {
    const patch = await createTrackedFilePatch(repositoryRoot, relativePath, entry.originalPath, gitConfig);
    if (!patch?.includes("\n@@ ")) return { supported: false };
    return { supported: true, status, patch };
  }

  // The path as given, not its real path: a link (a file turned into one, say)
  // would show its target's diff, and a submodule is a directory.
  const stat = await fs.promises.lstat(resolvedFilePath).catch(() => null);
  if (!stat?.isFile()) return { supported: false };

  // A path in HEAD needs no working-copy bytes: `git diff HEAD` reads the blobs,
  // its output is capped, and a binary file answers "Binary files … differ" with
  // no hunk. A new file (untracked, a staged addition, a conflict with no HEAD
  // blob) may need its bytes for an added-file patch, so only those are bounded.
  // A rename's blob lives under its old name in HEAD.
  const hasHeadFile = status !== "untracked"
    && await hasHeadBlob(repositoryRoot, entry.originalPath ?? relativePath, gitConfig);
  let newContent: string | undefined;
  if (!hasHeadFile) {
    if (stat.size > TEXT_PREVIEW_MAX_BYTES) return { supported: false };
    const buffer = fs.readFileSync(resolvedFilePath);
    if (hasNullByte(buffer)) return { supported: false };
    newContent = buffer.toString("utf8");
  }

  let patch: string;
  if (status === "untracked") {
    patch = createAddedFilePatch(relativePath, newContent!);
  } else {
    const trackedPatch = await createTrackedFilePatch(repositoryRoot, relativePath, entry.originalPath, gitConfig);
    if (trackedPatch === null) {
      if (status !== "added" || newContent === undefined) return { supported: false };
      patch = createAddedFilePatch(relativePath, newContent);
    } else {
      patch = trackedPatch;
    }
  }

  if (!patch.includes("\n@@ ")) return { supported: false };
  return { supported: true, status, patch };
}
