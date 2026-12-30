import path from "path";
import { compareFileNames } from "./search-tree";
import { isValidDirectoryName } from "./directory-browser";
import { RemoteError, type RemoteRuntime } from "./remote-connection";

export interface RemoteBrowseDirectory {
  name: string;
  path: string;
}

function sftpErrorCode(error: unknown): number | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : null;
}

async function remoteHome(runtime: RemoteRuntime): Promise<string> {
  try {
    const result = await runtime.client.exec('printf %s "$HOME"', { cwd: "/", timeoutMs: 5000 });
    const home = result.output.trim();
    if (result.exitCode === 0 && home.startsWith("/")) return path.posix.normalize(home);
  } catch {
    // Fall through to the remote cwd.
  }
  return path.posix.normalize(runtime.state.cwd || "/");
}

async function remoteCandidate(runtime: RemoteRuntime, requested?: string): Promise<string> {
  let candidate = (requested ?? "").trim();
  if (!candidate) candidate = runtime.state.cwd || "/";
  if (candidate === "~" || candidate.startsWith("~/")) {
    const home = await remoteHome(runtime);
    candidate = candidate === "~" ? home : path.posix.join(home, candidate.slice(2));
  }
  if (!candidate.startsWith("/")) {
    candidate = path.posix.resolve(runtime.state.cwd || "/", candidate);
  }
  return path.posix.resolve(candidate);
}

export async function resolveRemoteBrowseDirectory(runtime: RemoteRuntime, requested?: string): Promise<string> {
  const candidate = await remoteCandidate(runtime, requested);
  let resolved: string;
  try {
    resolved = await runtime.client.realpath(candidate);
  } catch (error) {
    const code = sftpErrorCode(error);
    if (code === 3) throw new RemoteError("Permission denied", 403);
    throw new RemoteError("Directory does not exist", 404);
  }
  const directoryStat = await runtime.client.stat(resolved).catch((error) => {
    const code = sftpErrorCode(error);
    if (code === 3) throw new RemoteError("Permission denied", 403);
    throw new RemoteError("Directory does not exist", 404);
  });
  if (!directoryStat.isDirectory) throw new RemoteError("Path is not a directory", 400);
  return resolved;
}

export async function listRemoteBrowseDirectories(runtime: RemoteRuntime, directory: string): Promise<RemoteBrowseDirectory[]> {
  const entries = await runtime.client.readdir(directory);
  const candidates = await Promise.all(entries
    .filter((entry) => entry.name !== "." && entry.name !== "..")
    .map(async (entry): Promise<RemoteBrowseDirectory | null> => {
      const entryPath = path.posix.join(directory, entry.name);
      let isDirectory = entry.stat.isDirectory;
      if (!isDirectory && entry.stat.isSymbolicLink) {
        try {
          const resolved = await runtime.client.stat(entryPath);
          isDirectory = resolved.isDirectory;
        } catch {
          return null;
        }
      }
      return isDirectory ? { name: entry.name, path: entryPath } : null;
    }));
  const isHidden = (entry: RemoteBrowseDirectory) => Number(entry.name.startsWith("."));
  return candidates
    .filter((entry): entry is RemoteBrowseDirectory => entry !== null)
    .sort((left, right) => isHidden(left) - isHidden(right) || compareFileNames(left.name, right.name));
}

export async function createRemoteBrowseDirectory(runtime: RemoteRuntime, parentPath: string, name: string): Promise<string> {
  const directoryName = name.trim();
  if (!isValidDirectoryName(directoryName)) {
    throw new RemoteError("Directory name must be a single folder name", 400);
  }
  const candidate = await remoteCandidate(runtime, parentPath);
  let resolvedParent: string;
  try {
    resolvedParent = await runtime.client.realpath(candidate);
  } catch (error) {
    const code = sftpErrorCode(error);
    if (code === 3) throw new RemoteError("Permission denied", 403);
    throw new RemoteError("Parent directory does not exist", 404);
  }
  const parentStat = await runtime.client.stat(resolvedParent).catch((error) => {
    const code = sftpErrorCode(error);
    if (code === 3) throw new RemoteError("Permission denied", 403);
    throw new RemoteError("Parent directory does not exist", 404);
  });
  if (!parentStat.isDirectory) throw new RemoteError("Parent path is not a directory", 400);
  const createdPath = path.posix.join(resolvedParent, directoryName);
  let exists = false;
  try {
    await runtime.client.lstat(createdPath);
    exists = true;
  } catch (error) {
    const code = sftpErrorCode(error);
    if (code === 3) throw new RemoteError("Permission denied", 403);
  }
  if (exists) throw new RemoteError("A file or directory with this name already exists", 409);
  try {
    await runtime.client.mkdir(createdPath);
  } catch (error) {
    const code = sftpErrorCode(error);
    if (code === 3) throw new RemoteError("Permission denied", 403);
    if (code === 2) throw new RemoteError("Parent directory does not exist", 404);
    if (code === 4) throw new RemoteError("A file or directory with this name already exists", 409);
    throw error;
  }
  return runtime.client.realpath(createdPath).catch(() => createdPath);
}

export function remoteBrowseErrorResponse(error: unknown): { error: string; status: number } {
  if (error instanceof RemoteError) return { error: error.message, status: error.status };
  return { error: error instanceof Error ? error.message : String(error), status: 500 };
}
