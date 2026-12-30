import path from "node:path";
import { isWindowsAbsolutePath } from "./paths";
import { readSessionHead, resolveSessionPath } from "./session-reader";
import type { RemoteClient, RemoteRuntime } from "./remote-connection";

export function normalizeRemotePath(value: string): string {
  return path.posix.normalize(value.replace(/\\/g, "/"));
}

export function isWithinRoot(filePath: string, root: string): boolean {
  const normalizedFile = normalizeRemotePath(filePath);
  const normalizedRoot = normalizeRemotePath(root);
  if (normalizedRoot === "/") return normalizedFile.startsWith("/");
  return normalizedFile === normalizedRoot || normalizedFile.startsWith(`${normalizedRoot}/`);
}

export async function sessionLocalCwd(sessionId: string | null | undefined): Promise<string | null> {
  if (!sessionId) return null;
  try {
    const sessionPath = await resolveSessionPath(sessionId);
    if (!sessionPath) return null;
    const head = readSessionHead(sessionPath);
    const cwd = head?.header.cwd;
    return typeof cwd === "string" && (cwd.startsWith("/") || isWindowsAbsolutePath(cwd)) ? normalizeRemotePath(cwd) : null;
  } catch {
    return null;
  }
}

// pi-web's chat links resolve relative tool paths against the session's local cwd.
// When the session is remote, translate those local-rooted paths back onto the remote cwd.
export async function mapLocalPathToRemote(
  runtime: RemoteRuntime,
  filePath: string,
  sessionId: string | null | undefined,
): Promise<string> {
  const normalized = normalizeRemotePath(filePath);
  const remoteRoot = normalizeRemotePath(runtime.state.cwd || "/");
  if (isWithinRoot(normalized, remoteRoot)) return normalized;
  const localCwd = await sessionLocalCwd(sessionId);
  if (!localCwd || !isWithinRoot(normalized, localCwd)) return normalized;
  const relative = path.posix.relative(localCwd, normalized);
  if (!relative) return remoteRoot;
  return path.posix.join(remoteRoot, relative);
}

/**
 * Resolves symlinks for an existing path, or for the deepest existing ancestor
 * of a path that is about to be created. This keeps SFTP access checks honest
 * when a remote directory contains links pointing outside the workspace root.
 */
export async function canonicalRemotePath(client: RemoteClient, targetPath: string): Promise<string> {
  let current = normalizeRemotePath(targetPath);
  const suffix: string[] = [];
  while (true) {
    try {
      const resolved = normalizeRemotePath(await client.realpath(current));
      return suffix.length > 0 ? path.posix.join(resolved, ...suffix.reverse()) : resolved;
    } catch {
      const parent = path.posix.dirname(current);
      if (parent === current) {
        return suffix.length > 0 ? path.posix.join(current, ...suffix.reverse()) : current;
      }
      suffix.push(path.posix.basename(current));
      current = parent;
    }
  }
}

export async function resolveRemoteRoot(runtime: RemoteRuntime): Promise<{ root: string; canonicalRoot: string }> {
  const root = normalizeRemotePath(runtime.state.cwd || "/");
  const canonicalRoot = await canonicalRemotePath(runtime.client, root);
  return { root, canonicalRoot };
}

export interface RemotePathAccess {
  requested: string;
  mapped: string;
  canonical: string;
  root: string;
  canonicalRoot: string;
  byRoot: boolean;
}

export async function resolveRemotePathAccess(
  runtime: RemoteRuntime,
  filePath: string,
  sessionId: string | null | undefined,
): Promise<RemotePathAccess> {
  const requested = normalizeRemotePath(filePath);
  const mapped = await mapLocalPathToRemote(runtime, requested, sessionId);
  const { root, canonicalRoot } = await resolveRemoteRoot(runtime);
  const canonical = await canonicalRemotePath(runtime.client, mapped);
  return {
    requested,
    mapped,
    canonical,
    root,
    canonicalRoot,
    byRoot: isWithinRoot(canonical, canonicalRoot),
  };
}
