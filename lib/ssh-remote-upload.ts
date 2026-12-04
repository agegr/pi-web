// The server half of writing an upload where the session actually works: a
// session whose tools `pi-ssh-remote` routes to another machine gets its files
// on that machine, so a file dropped into Pi Web arrives where the agent can
// read it. The route keeps its own rules (same-origin, the folder allow-list,
// the 100MB cap); this module only answers "somewhere else?", and where.
//
// A session that recorded a remote workspace but cannot be written to is said
// so: it never falls back to writing on this machine, which is the very thing
// this feature exists to stop.

import { getLiveRpcSession } from "./rpc-manager";
import { getSessionEntries, readSessionHeader, resolveSessionPath } from "./session-reader";
import {
  decideRemoteUpload,
  parseRemoteInspection,
  pushFileOverSsh,
  remoteDirectoryFor,
  remoteInspectCommand,
  remoteUploadCommand,
  runOverSsh,
  type RemoteUploadDecision,
  type RemoteWorkspaceTarget,
  type SshUploadStrategy,
} from "./ssh-remote-workspace";

/** A session to write into: its recorded endpoint, and the folder it started in. */
export type RemoteUploadWorkspace = RemoteWorkspaceTarget;

/**
 * The session's workspace, read the way the session page reads it: the live
 * wrapper first (a session that connected a moment ago has its record in memory
 * before the log has it), then the file. A session that is not known at all is
 * `local`: the file API has already decided which folder this is. The decision
 * itself is `decideRemoteUpload()`, pure over the entries it is given.
 */
export async function resolveRemoteUploadWorkspace(sessionId: string): Promise<RemoteUploadDecision> {
  const live = getLiveRpcSession(sessionId);
  if (live) {
    const manager = live.inner.sessionManager;
    return decideRemoteUpload(manager.getEntries(), manager.getHeader()?.cwd);
  }
  const filePath = await resolveSessionPath(sessionId);
  if (!filePath) return { kind: "local" };
  return decideRemoteUpload(getSessionEntries(filePath), readSessionHeader(filePath)?.cwd);
}

/** One upload's parts: where in the panel's folder, and the bytes. */
export interface RemoteUploadFile {
  path: string;
  bytes: Uint8Array;
}

export interface RemoteUploadResult {
  uploaded: string[];
  skipped: string[];
  /** Refused because the path is already there, what a local `error` upload calls a conflict. */
  conflicts: string[];
  errors: Array<{ name: string; error: string }>;
  /** The endpoint and the remote folder the files went to. */
  endpoint: string;
  directory: string;
}

/** A folder that has nothing to do with the session's workspace. */
function outsideWorkspaceText(endpoint: string, cwd: string): string {
  return `This folder is not part of the session's own workspace, so its SSH workspace (${endpoint}:${cwd}) was left alone.`;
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
    return { refusal: outsideWorkspaceText(workspace.target.endpoint, workspace.target.cwd) };
  }
  const result: RemoteUploadResult = {
    uploaded: [], skipped: [], conflicts: [], errors: [],
    endpoint: workspace.target.endpoint,
    directory,
  };
  for (const file of files) {
    const command = remoteUploadCommand(directory, file.path, strategy);
    if (command === null) {
      result.errors.push({ name: file.path, error: "Unsafe path" });
      continue;
    }
    const pushed = await pushFileOverSsh(workspace.target, command, file.bytes);
    if (pushed.outcome === "ok") result.uploaded.push(file.path);
    else if (pushed.outcome === "skipped") result.skipped.push(file.path);
    else if (pushed.outcome === "exists") result.conflicts.push(file.path);
    else result.errors.push({ name: file.path, error: pushed.error ?? "The SSH upload failed" });
  }
  return result;
}

/** What is already in the remote folder, as the local `upload-check` says it. */
export interface RemoteInspection {
  directory: string;
  conflicts: string[];
  nonReplaceable: string[];
}

/**
 * Asks the far machine what is already at each path, so the explorer's replace
 * or skip question is about the remote folder and not about the local one.
 */
export async function inspectRemoteWorkspace(
  workspace: RemoteUploadWorkspace,
  localDirectory: string,
  uploadPaths: readonly string[],
): Promise<RemoteInspection | { refusal: string }> {
  const directory = remoteDirectoryFor(localDirectory, workspace.sessionCwd, workspace.target.cwd);
  if (directory === null) {
    return { refusal: outsideWorkspaceText(workspace.target.endpoint, workspace.target.cwd) };
  }
  const command = remoteInspectCommand(directory, uploadPaths);
  if (command === null) return { refusal: "Unsafe path" };
  const run = await runOverSsh(workspace.target, command);
  if (run.outcome !== "ok") {
    return { refusal: `The SSH workspace could not be checked: ${run.error ?? "the far machine said no"}` };
  }
  return { directory, ...parseRemoteInspection(run.stdout, uploadPaths) };
}
