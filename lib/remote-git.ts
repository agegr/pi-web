import path from "path";
import { NextResponse } from "next/server";
import type { GitFileDiffResponse, GitFileStatusKind } from "./git-types";
import { classifyGitStatus, parseGitPorcelainV1 } from "./git-status";
import { TEXT_PREVIEW_MAX_BYTES } from "./file-types";
import { getRemoteRuntime, RemoteError, shellQuote, type RemoteRuntime } from "./remote-connection";
import { readOnlyGitShellPrefix } from "./git-environment";
import { normalizeRemotePath, isWithinRoot, mapLocalPathToRemote, canonicalRemotePath, resolveRemoteRoot } from "./remote-paths";

const GIT_TIMEOUT_MS = 10_000;
const GIT_DIFF_MAX_BYTES = 1024 * 1024;

export async function runRemoteGit(
  runtime: RemoteRuntime,
  cwd: string,
  args: string[],
  timeoutMs: number = GIT_TIMEOUT_MS,
): Promise<{ output: string; exitCode: number | null } | null> {
  try {
    const command = `${readOnlyGitShellPrefix} git -C ${shellQuote(cwd)} -c diff.autoRefreshIndex=false ${args.map(shellQuote).join(" ")}`;
    return await runtime.client.exec(command, { cwd, timeoutMs });
  } catch {
    return null;
  }
}

async function findExistingRemoteDirectory(runtime: RemoteRuntime, start: string): Promise<string | null> {
  let current = normalizeRemotePath(start);
  while (true) {
    try {
      const stat = await runtime.client.stat(current);
      if (stat.isDirectory) return current;
    } catch {
      // Walk up to an ancestor that still exists (a deleted file's folder may be gone).
    }
    const parent = path.posix.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

async function findRemoteRepositoryRoot(runtime: RemoteRuntime, cwd: string, filePath: string): Promise<string | null> {
  const existingDir = await findExistingRemoteDirectory(runtime, path.posix.dirname(filePath));
  if (existingDir) {
    const result = await runRemoteGit(runtime, existingDir, ["rev-parse", "--show-toplevel"]);
    const root = result && result.exitCode === 0 ? result.output.trim().split(/\r?\n/).filter(Boolean).pop() : null;
    if (root) return normalizeRemotePath(root);
  }
  const fallbackDir = await findExistingRemoteDirectory(runtime, cwd);
  if (!fallbackDir) return null;
  const result = await runRemoteGit(runtime, fallbackDir, ["rev-parse", "--show-toplevel"]);
  const root = result && result.exitCode === 0 ? result.output.trim().split(/\r?\n/).filter(Boolean).pop() : null;
  return root ? normalizeRemotePath(root) : null;
}

async function readRemoteStatusEntries(runtime: RemoteRuntime, repositoryRoot: string, relativePath: string) {
  const result = await runRemoteGit(runtime, repositoryRoot, [
    "--literal-pathspecs",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=all",
    "--no-renames",
    "--",
    relativePath,
  ]);
  return result && result.exitCode === 0 ? parseGitPorcelainV1(result.output) : [];
}

async function readRemoteStagedRenameSource(runtime: RemoteRuntime, repositoryRoot: string, relativePath: string): Promise<string | undefined> {
  const result = await runRemoteGit(runtime, repositoryRoot, [
    "diff",
    "--cached",
    "--no-ext-diff",
    "-M",
    "--name-status",
    "-z",
    "HEAD",
  ]);
  if (!result || result.exitCode !== 0) return undefined;
  const records = result.output.split("\0");
  for (let i = 0; i < records.length && records[i];) {
    const status = records[i];
    if (status.startsWith("R") || status.startsWith("C")) {
      if (status.startsWith("R") && records[i + 2] === relativePath) return records[i + 1];
      i += 3;
    } else {
      i += 2;
    }
  }
  return undefined;
}

async function createRemoteTrackedPatch(
  runtime: RemoteRuntime,
  repositoryRoot: string,
  relativePath: string,
  originalPath?: string,
): Promise<string | null> {
  const paths = originalPath && originalPath !== relativePath ? [originalPath, relativePath] : [relativePath];
  const result = await runRemoteGit(runtime, repositoryRoot, [
    "--literal-pathspecs",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--unified=3",
    "HEAD",
    "--",
    ...paths,
  ]);
  if (!result || result.exitCode !== 0) return null;
  return result.output;
}

async function hasRemoteHeadBlob(runtime: RemoteRuntime, repositoryRoot: string, gitPath: string): Promise<boolean> {
  const result = await runRemoteGit(runtime, repositoryRoot, ["cat-file", "-t", `HEAD:${gitPath}`]);
  return Boolean(result && result.exitCode === 0 && result.output.trim() === "blob");
}

function hasNullByte(buffer: Buffer): boolean {
  return buffer.includes(0);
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

async function remoteGitFileDiff(
  runtime: RemoteRuntime,
  cwd: string,
  filePath: string,
  sessionId: string | null,
): Promise<GitFileDiffResponse> {
  const mappedFilePath = await mapLocalPathToRemote(runtime, filePath, sessionId);
  const mappedCwd = await mapLocalPathToRemote(runtime, cwd, sessionId);
  const { canonicalRoot } = await resolveRemoteRoot(runtime);
  const [canonicalFilePath, canonicalCwd] = await Promise.all([
    canonicalRemotePath(runtime.client, mappedFilePath),
    canonicalRemotePath(runtime.client, mappedCwd),
  ]);
  if (!isWithinRoot(canonicalFilePath, canonicalRoot) || !isWithinRoot(canonicalCwd, canonicalRoot)) {
    throw new RemoteError("Access denied", 403);
  }
  const repositoryRoot = await findRemoteRepositoryRoot(runtime, mappedCwd, mappedFilePath);
  if (!repositoryRoot) return { supported: false };
  const relativePath = path.posix.relative(repositoryRoot, mappedFilePath);
  if (!relativePath || relativePath === ".." || relativePath.startsWith("../") || path.posix.isAbsolute(relativePath)) {
    return { supported: false };
  }

  const entries = await readRemoteStatusEntries(runtime, repositoryRoot, relativePath);
  let entry = entries.find((candidate) => candidate.path === relativePath);
  if (!entry) return { supported: false };
  if (entry.indexStatus === "A") {
    const originalPath = await readRemoteStagedRenameSource(runtime, repositoryRoot, relativePath);
    if (originalPath) entry = { ...entry, indexStatus: "R", originalPath };
  }

  const { status } = classifyGitStatus(entry);
  if (status === "deleted") {
    const patch = await createRemoteTrackedPatch(runtime, repositoryRoot, relativePath, entry.originalPath);
    if (!patch?.includes("\n@@ ")) return { supported: false };
    return { supported: true, status, patch };
  }

  const stat = await runtime.client.lstat(mappedFilePath).catch(() => null);
  if (!stat?.isFile) return { supported: false };

  const hasHeadFile = status !== "untracked"
    && await hasRemoteHeadBlob(runtime, repositoryRoot, entry.originalPath ?? relativePath);
  let newContent: string | undefined;
  if (!hasHeadFile) {
    if (stat.size > TEXT_PREVIEW_MAX_BYTES) return { supported: false };
    const buffer = await runtime.client.readFile(mappedFilePath, TEXT_PREVIEW_MAX_BYTES);
    if (hasNullByte(buffer)) return { supported: false };
    newContent = buffer.toString("utf8");
  }

  let patch: string;
  if (status === "untracked") {
    patch = createAddedFilePatch(relativePath, newContent!);
  } else {
    const trackedPatch = await createRemoteTrackedPatch(runtime, repositoryRoot, relativePath, entry.originalPath);
    if (trackedPatch === null) {
      if (status !== "added" || newContent === undefined) return { supported: false };
      patch = createAddedFilePatch(relativePath, newContent);
    } else {
      patch = trackedPatch;
    }
  }

  if (!patch.includes("\n@@ ")) return { supported: false };
  return { supported: true, status: status as GitFileStatusKind, patch };
}

export async function handleRemoteGitDiff(cwd: string, filePath: string, sessionId: string): Promise<NextResponse> {
  try {
    const runtime = await getRemoteRuntime(sessionId);
    if (!runtime) return NextResponse.json({ error: "Remote is disconnected" }, { status: 409 });
    return NextResponse.json(await remoteGitFileDiff(runtime, cwd, filePath, sessionId));
  } catch (error) {
    if (error instanceof RemoteError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
