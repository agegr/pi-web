import { lstatSync, readlinkSync, realpathSync, statSync, symlinkSync } from "fs";
import { dirname, resolve } from "path";
import { errorCode } from "./errors";
import { inferRemovedWorktree } from "./worktree";

// A project folder that was moved or renamed (#2569): its sessions keep the old
// path, so a link there to the new folder brings all of them back, and no
// session file is rewritten.

export type MovedFolderRefusal = "cwd-invalid" | "cwd-exists" | "removed-worktree" | "parent-missing";

export class MovedFolderError extends Error {
  constructor(readonly code: MovedFolderRefusal, message: string, readonly path: string) {
    super(message);
    this.name = "MovedFolderError";
  }
}

const MAX_LINKS = 40;

/**
 * Where the link goes: `cwd`, or, when `cwd` is itself a link whose target is
 * gone (a project moved a second time), the end of that chain. Nothing is ever
 * there already, so no link is replaced.
 */
function missingEnd(cwd: string): string {
  let path = resolve(cwd);
  for (let i = 0; i < MAX_LINKS; i++) {
    let isLink: boolean;
    try {
      isLink = lstatSync(path).isSymbolicLink();
    } catch (error) {
      if (errorCode(error) === "ENOENT") return path;
      throw error;
    }
    if (!isLink) break;
    path = resolve(dirname(path), readlinkSync(path));
  }
  throw new MovedFolderError("cwd-exists", `The session's folder still exists: ${cwd}`, cwd);
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The link that would bring `cwd` back as `targetCwd`, both checked; `create()` makes it. */
export function planMovedFolderLink(cwd: string, targetCwd: string): { path: string; target: string; create: () => void } {
  if (!isDirectory(targetCwd)) {
    throw new MovedFolderError("cwd-invalid", `Directory does not exist: ${targetCwd}`, targetCwd);
  }
  const path = missingEnd(cwd);
  // A removed worktree was not moved, and a link would take the folder its branch gets again.
  if (inferRemovedWorktree(path)) {
    throw new MovedFolderError("removed-worktree", `The worktree was removed: ${path}`, path);
  }
  const parent = dirname(path);
  if (!isDirectory(parent)) {
    throw new MovedFolderError("parent-missing", `Directory does not exist: ${parent}`, parent);
  }
  const target = realpathSync(targetCwd);
  // A junction needs no privilege on Windows, unlike a symlink; elsewhere the type is ignored.
  return { path, target, create: () => symlinkSync(target, path, "junction") };
}
