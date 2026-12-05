import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { addWorktree, findCurrentWorktreePath, isWorktreeRoot, listWorktrees, removeWorktree, resolveProject, WorktreeBranchInUseError, worktreeRemovalRequiresForce } from "@/lib/worktree";
import { allowFileRoot, getAllowedFileRoots, isExistingFilePathAllowed, isFilePathAllowed } from "@/lib/file-access";
import { projectIdentityKey } from "@/lib/project-identity";
import { errorMessage } from "@/lib/errors";
import { cwdMissingBody } from "@/lib/missing-cwd";

/** Same gate as /api/files: only session cwds / project roots / explicitly
 *  allowed dirs may be inspected or mutated through this endpoint. */
async function checkCwdAllowed(cwd: string): Promise<NextResponse | null> {
  const allowedRoots = await getAllowedFileRoots();
  if (!isFilePathAllowed(cwd, allowedRoots) || !isExistingFilePathAllowed(cwd, allowedRoots)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  return null;
}

/**
 * Worktree mutations belong to a repository or worktree root, not a
 * subdirectory inside a repository: otherwise a subdirectory workspace could
 * create (and auto-allow) or delete worktrees of its enclosing repository.
 */
async function checkWorktreeRootAllowed(cwd: string): Promise<NextResponse | null> {
  if (await isWorktreeRoot(cwd) === false) {
    return NextResponse.json(
      { error: "Worktrees can only be managed from a repository or worktree root" },
      { status: 403 },
    );
  }
  return null;
}

/** True when `repoRoot`'s worktree list answers and `cwd` is none of its checkouts. */
async function isRemovedFrom(repoRoot: string, cwd: string): Promise<boolean> {
  try {
    return findCurrentWorktreePath(await listWorktrees(repoRoot), cwd) === null;
  } catch {
    return false;
  }
}

// GET /api/worktrees?cwd=  →  { projectRoot, projectKey, isGit, isTopLevel, currentWorktreePath, worktrees, removedWorktree? }
export async function GET(req: Request) {
  try {
    const cwd = new URL(req.url).searchParams.get("cwd");
    if (!cwd) {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    // A removed worktree's folder is gone, so the existing-path check below
    // would refuse it as outside the roots: answer the typed refusal instead,
    // for a path the roots allow by name, so a new session leaves it (#1875).
    if (!existsSync(cwd) && isFilePathAllowed(cwd, await getAllowedFileRoots())) {
      return NextResponse.json(cwdMissingBody(cwd), { status: 400 });
    }
    const denied = await checkCwdAllowed(cwd);
    if (denied) return denied;

    const project = await resolveProject(cwd);
    let worktrees: Awaited<ReturnType<typeof listWorktrees>> = [];
    let currentWorktreePath: string | null = null;
    let isGit = true;
    let removedWorktree = false;
    try {
      worktrees = await listWorktrees(cwd);
      currentWorktreePath = findCurrentWorktreePath(worktrees, cwd);
    } catch {
      isGit = false;
      // Git refused a folder resolveProject() takes for a linked worktree:
      // maybe one removed with its folder still standing (an interrupted
      // removal, or something that recreated it), no place for a new session
      // just as when the folder is gone (#1875, #1925). Only the repository
      // can say so: a live worktree fails here too (a timeout, ownership).
      removedWorktree = project.isWorktree && await isRemovedFrom(project.projectRoot, cwd);
    }
    if (project.isTopLevel && currentWorktreePath !== null) {
      // Every listed path is a git-verified worktree of this project; allow the
      // file explorer to browse them even before they have any session (the
      // in-memory allowlist from addWorktree does not survive server restarts).
      for (const w of worktrees) allowFileRoot(w.path);
    } else {
      // A subdirectory keeps its own project root and file allow-list boundary:
      // keep `isGit` for the sidebar's disabled "Open repo root" guide, but do
      // not expose or grant file access to the enclosing repo or its worktrees.
      worktrees = [];
      currentWorktreePath = null;
    }
    return NextResponse.json({
      projectRoot: project.projectRoot,
      projectKey: projectIdentityKey(project.projectRoot),
      isGit,
      isTopLevel: project.isTopLevel,
      currentWorktreePath,
      worktrees,
      ...(removedWorktree ? { removedWorktree: true } : {}),
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// POST /api/worktrees  body: { cwd, branch }  →  { path, branch }
//   409 { code: "branch_in_use", branch, worktreePath } when another worktree has the branch,
//   code "branch_worktree_missing" when that worktree's folder is gone (git worktree prune clears it)
export async function POST(req: Request) {
  try {
    const body = await req.json() as { cwd?: string; branch?: string };
    if (!body.cwd || typeof body.cwd !== "string") {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    if (!body.branch || typeof body.branch !== "string") {
      return NextResponse.json({ error: "branch is required" }, { status: 400 });
    }
    const denied = await checkCwdAllowed(body.cwd);
    if (denied) return denied;
    if (!existsSync(body.cwd)) {
      return NextResponse.json({ error: `Directory does not exist: ${body.cwd}` }, { status: 400 });
    }
    const rootDenied = await checkWorktreeRootAllowed(body.cwd);
    if (rootDenied) return rootDenied;

    const result = await addWorktree(body.cwd, body.branch);
    return NextResponse.json(result);
  } catch (error) {
    const message = errorMessage(error);
    if (error instanceof WorktreeBranchInUseError) {
      return NextResponse.json(
        {
          error: message,
          code: error.missing ? "branch_worktree_missing" : "branch_in_use",
          branch: error.branch,
          worktreePath: error.worktreePath,
        },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

// DELETE /api/worktrees  body: { cwd, path, force? }
export async function DELETE(req: Request) {
  try {
    const body = await req.json() as { cwd?: string; path?: string; force?: boolean };
    if (!body.cwd || typeof body.cwd !== "string") {
      return NextResponse.json({ error: "cwd is required" }, { status: 400 });
    }
    if (!body.path || typeof body.path !== "string") {
      return NextResponse.json({ error: "path is required" }, { status: 400 });
    }
    const denied = await checkCwdAllowed(body.cwd);
    if (denied) return denied;
    const rootDenied = await checkWorktreeRootAllowed(body.cwd);
    if (rootDenied) return rootDenied;

    await removeWorktree(body.cwd, body.path, body.force === true);
    return NextResponse.json({ success: true });
  } catch (error) {
    const message = errorMessage(error);
    // Git refuses some worktree removals without --force, including worktrees
    // with submodule state. Surface that so the UI can offer confirmation.
    const dirty = worktreeRemovalRequiresForce(message);
    return NextResponse.json({ error: message, dirty }, { status: dirty ? 409 : 400 });
  }
}
