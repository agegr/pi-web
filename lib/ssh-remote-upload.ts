// The server half of writing an upload where the session actually works: a
// session whose tools `pi-ssh-remote` routes to another machine gets its files
// on that machine, so a file dropped into Pi Web arrives where the agent can
// read it. The route keeps its own rules (same-origin, the folder allow-list,
// the 100MB cap); this module only answers "somewhere else?", and where.

import { getSessionEntries, readSessionHeader, resolveSessionPath } from "./session-reader";
import {
  pushFileOverSsh,
  readSessionSshWorkspace,
  remoteDirectoryFor,
  remoteUploadCommand,
  resolveSshTarget,
  type SshTarget,
  type SshUploadStrategy,
} from "./ssh-remote-workspace";

/** A session to write into: its recorded endpoint, and the folder it started in. */
export interface RemoteUploadWorkspace {
  target: SshTarget;
  /** The session's own folder on this machine, the one the panel shows. */
  sessionCwd: string;
}

/**
 * The session's workspace, when it is another machine that can be written to.
 * Null for a local session, one that disconnected, a session that is gone, and
 * an endpoint the extension never recorded.
 */
export async function resolveRemoteUploadWorkspace(sessionId: string): Promise<RemoteUploadWorkspace | null> {
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) return null;
  const workspace = readSessionSshWorkspace(getSessionEntries(filePath));
  if (!workspace) return null;
  const target = resolveSshTarget(workspace);
  if ("refusal" in target) return null;
  const sessionCwd = readSessionHeader(filePath)?.cwd;
  if (!sessionCwd) return null;
  return { target, sessionCwd };
}

/** One upload's parts: where in the panel's folder, and the bytes. */
export interface RemoteUploadFile {
  path: string;
  bytes: Uint8Array;
}

export interface RemoteUploadResult {
  uploaded: string[];
  skipped: string[];
  errors: Array<{ name: string; error: string }>;
  /** The endpoint and the remote folder the files went to. */
  endpoint: string;
  directory: string;
}

/**
 * Pushes each file into the mapped remote folder, one ssh connection each.
 * The panel's folder maps to the session's workspace plus its own path inside
 * it; a folder outside that workspace has nothing to do with the session, and
 * nothing is written for it.
 */
export async function uploadToRemoteWorkspace(
  workspace: RemoteUploadWorkspace,
  localDirectory: string,
  files: readonly RemoteUploadFile[],
  strategy: SshUploadStrategy,
): Promise<RemoteUploadResult | { refusal: string }> {
  const directory = remoteDirectoryFor(localDirectory, workspace.sessionCwd, workspace.target.cwd);
  if (directory === null) {
    return {
      refusal: `This folder is not part of the session's own workspace, so its SSH workspace (${workspace.target.endpoint}:${workspace.target.cwd}) was left alone.`,
    };
  }
  const result: RemoteUploadResult = { uploaded: [], skipped: [], errors: [], endpoint: workspace.target.endpoint, directory };
  for (const file of files) {
    const pushed = await pushFileOverSsh(workspace.target, remoteUploadCommand(directory, file.path, strategy), file.bytes);
    if (pushed.outcome === "ok") result.uploaded.push(file.path);
    else if (pushed.outcome === "skipped") result.skipped.push(file.path);
    else if (pushed.outcome === "exists") result.errors.push({ name: file.path, error: "Already exists" });
    else result.errors.push({ name: file.path, error: pushed.error ?? "The SSH upload failed" });
  }
  return result;
}
