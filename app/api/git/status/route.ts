import fs from "fs";
import { NextRequest, NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed, isFilePathAllowed, isWindowsAbsolutePath } from "@/lib/file-access";
import { getGitStatus } from "@/lib/git-changes";
import { errorMessage } from "@/lib/errors";
import path from "path";
import { getRemoteRuntime, getRemoteStateWithStatus } from "@/lib/remote-connection";
import { parseGitPorcelainV1, classifyGitStatus } from "@/lib/git-status";
import { canonicalRemotePath, isWithinRoot, resolveRemoteRoot } from "@/lib/remote-paths";
import { runRemoteGit } from "@/lib/remote-git";

async function remoteGitStatus(cwd: string, sessionId: string) {
  const runtime = await getRemoteRuntime(sessionId);
  if (!runtime) return NextResponse.json({ error: "Remote is disconnected" }, { status: 409 });
  const normalizedCwd = path.posix.normalize(cwd.replace(/\\/g, "/"));
  const { canonicalRoot } = await resolveRemoteRoot(runtime);
  const canonicalCwd = await canonicalRemotePath(runtime.client, normalizedCwd);
  if (!isWithinRoot(canonicalCwd, canonicalRoot)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  const directory = await runtime.client.stat(normalizedCwd);
  if (!directory.isDirectory) return NextResponse.json({ error: "Not a directory" }, { status: 400 });
  const [root, status, branch] = await Promise.all([
    runRemoteGit(runtime, normalizedCwd, ["rev-parse", "--show-toplevel"], 8000),
    runRemoteGit(runtime, normalizedCwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all", "--no-renames"], 8000),
    runRemoteGit(runtime, normalizedCwd, ["branch", "--show-current"], 8000),
  ]);
  if (!root || root.exitCode !== 0 || !status || status.exitCode !== 0) {
    return NextResponse.json({ isGitRepository: false, repositoryRoot: null, files: [], additions: 0, deletions: 0, branch: null });
  }
  const repositoryRoot = path.posix.normalize(root.output.trim().split(/\r?\n/).filter(Boolean).pop() || normalizedCwd);
  const files = parseGitPorcelainV1(status.output).flatMap((entry) => {
    const absoluteFile = path.posix.join(repositoryRoot, entry.path);
    const relative = path.posix.relative(normalizedCwd, absoluteFile);
    if (relative === ".." || relative.startsWith("../") || path.posix.isAbsolute(relative)) return [];
    return [{
      filePath: path.posix.join(normalizedCwd, relative),
      ...classifyGitStatus(entry),
      indexStatus: entry.indexStatus,
      worktreeStatus: entry.worktreeStatus,
    }];
  });
  const branchName = branch && branch.exitCode === 0 ? branch.output.trim().split(/\r?\n/)[0] || null : null;
  return NextResponse.json({ isGitRepository: true, repositoryRoot, files, additions: 0, deletions: 0, branch: branchName });
}

export async function GET(request: NextRequest) {
  try {
    const cwd = request.nextUrl.searchParams.get("cwd") ?? "";
    if (!cwd || (!cwd.startsWith("/") && !isWindowsAbsolutePath(cwd))) {
      return NextResponse.json({ error: "cwd must be an absolute path" }, { status: 400 });
    }

    const sessionId = request.nextUrl.searchParams.get("sessionId");
    if (sessionId && (await getRemoteStateWithStatus(sessionId)).connected) return await remoteGitStatus(cwd, sessionId);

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

    // A closed request (a newer refresh replaced it) stops its scan.
    return NextResponse.json(await getGitStatus(cwd, request.signal));
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
