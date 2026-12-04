// A session whose workspace is another machine: `pi-ssh-remote` routes pi's file
// and shell tools over SSH and records where it did that in the session's own
// log. Pi Web reads that record for two things: saying in the file panel that
// the session works somewhere else, and writing an upload where the session
// actually is. Reading an entry the same way is what `lib/session-tool-selection.ts`
// does for pi Web's own pins.
//
// Nothing here takes a host from a request: the endpoint must be one the
// extension itself recorded in `ssh-remote-config.json`, and a remote path is
// always the session's recorded workspace plus the upload's relative path.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { SESSION_ID_PATTERN } from "./session-ui-state-shared";
import { quoteShellWord, splitShellWords, type ShellWord } from "./shell-words";
import type { SessionEntry } from "./types";

/** The entry type `pi-ssh-remote` appends (`index.ts`, `SESSION_STATE_ENTRY_TYPE`). */
export const SSH_REMOTE_ENTRY_TYPE = "pi-ssh-remote-state";
/** Its current shape is version 1; anything else is not read. */
const SSH_REMOTE_ENTRY_VERSION = 1;
/** The config file the extension keeps, in pi's agent dir. */
export const SSH_REMOTE_CONFIG_FILE = "ssh-remote-config.json";
/** Refuse a config this big rather than parse it. */
const MAX_SSH_REMOTE_CONFIG_BYTES = 256 * 1000;
/** One ssh error line is enough to say what went wrong. */
const MAX_SSH_ERROR_BYTES = 4000;
/** An upload's ssh connection: long enough for a 100MB file on a real link. */
export const SSH_PUSH_TIMEOUT_MS = 5 * 60 * 1000;
/** The exit status `remoteUploadCommand` leaves for a path that already exists. */
export const SSH_CONFLICT_EXIT = 17;
/** …and the one it leaves when an existing path should be left alone. */
export const SSH_SKIP_EXIT = 20;

/** Where one session's workspace is, as its own record says. */
export interface SshWorkspace {
  /** `user@host[:port]`, the extension's endpoint key for this command. */
  endpoint: string;
  /** The ssh command line the extension recorded. */
  command: string;
  /** The workspace on that machine, an absolute remote path. */
  cwd: string;
}

/** A workspace that can be written to: words to run `ssh` with, and where. */
export interface SshTarget extends SshWorkspace {
  /** `ssh` and its recorded options, ready for `spawn` with no shell. */
  argv: string[];
}

interface SshRemoteConfigEntry {
  sshCommand?: string;
  note?: string;
}

export type SshRemoteConfig = Record<string, SshRemoteConfigEntry>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One entry's data as the extension writes it; undefined for anything else. */
function parseWorkspaceData(data: unknown): { command: string; cwd: string; routeRemoteTools: boolean } | undefined {
  if (!isPlainObject(data) || data.version !== SSH_REMOTE_ENTRY_VERSION || data.connected !== true) return undefined;
  const { command, cwd, routeRemoteTools } = data;
  if (typeof command !== "string" || !command.trim()) return undefined;
  if (typeof cwd !== "string" || !cwd.trim()) return undefined;
  // Tunnel mode forwards ports and leaves pi's tools local: an upload belongs
  // on this machine there, so only a routed workspace counts.
  if (routeRemoteTools === false) return undefined;
  return { command, cwd, routeRemoteTools: true };
}

/**
 * The session's newest workspace record, or null when it works on this machine
 * (no record, a record that says disconnected, or one that is not understood).
 * `config` is the extension's endpoint list, which gives the endpoint its label;
 * a caller that already read it passes it in.
 */
export function readSessionSshWorkspace(
  entries: readonly SessionEntry[],
  config: SshRemoteConfig = readSshRemoteConfig(),
): SshWorkspace | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.type !== "custom" || entry.customType !== SSH_REMOTE_ENTRY_TYPE) continue;
    const parsed = parseWorkspaceData(entry.data);
    if (!parsed) return null;
    // The endpoint label is the extension's key for the command it recorded,
    // so it comes from the same config the target is checked against.
    const endpoint = sshEndpointOf(parsed.command, config);
    return { endpoint: endpoint ?? hostOf(parsed.command), command: parsed.command, cwd: parsed.cwd };
  }
  return null;
}

/**
 * `user@host:port` of the config entry whose recorded command is `command`,
 * which is also how a command is allowed at all: only endpoints the extension
 * itself wrote down can be written to. Undefined when no entry has it.
 */
export function sshEndpointOf(command: string, config: SshRemoteConfig): string | undefined {
  for (const [key, entry] of Object.entries(config)) {
    if (entry?.sshCommand === command) return key;
  }
  return undefined;
}

/**
 * `user@host` read off the command line for display, when the config has no
 * key for it. The first word that is neither an option nor an option's value.
 */
export function hostOf(command: string): string {
  const words = literalWords(command).slice(1);
  const valueTaking = new Set(["-p", "-i", "-l", "-e", "-b", "-c", "-D", "-L", "-R", "-w", "-J", "-o", "-Q", "-F"]);
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (word === undefined || word.startsWith("-")) {
      if (valueTaking.has(word)) index += 1;
      continue;
    }
    return word.replace(/^@+/, "");
  }
  return command;
}

/** The command's words, each literal; an empty array when it is not that simple. */
function literalWords(command: string): string[] {
  const split = splitShellWords(command.trim());
  if (!("words" in split)) return [];
  const words: string[] = [];
  for (const word of split.words as ShellWord[]) {
    const literal = word.parts.every((part) => part.type === "text") ? word.text : undefined;
    if (literal === undefined) return [];
    words.push(literal);
  }
  return words;
}

/** The config the extension keeps; empty when it is missing, too big, or unreadable. */
export function readSshRemoteConfig(agentDir: string = getAgentDir()): SshRemoteConfig {
  const file = path.join(agentDir, SSH_REMOTE_CONFIG_FILE);
  try {
    if (!fs.statSync(file).isFile() || fs.statSync(file).size > MAX_SSH_REMOTE_CONFIG_BYTES) return {};
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isPlainObject(parsed) || !isPlainObject(parsed.endpoints)) return {};
    const config: SshRemoteConfig = {};
    for (const [key, entry] of Object.entries(parsed.endpoints as Record<string, unknown>)) {
      if (typeof key !== "string" || !isPlainObject(entry)) continue;
      const sshCommand = entry.sshCommand;
      const note = entry.note;
      config[key] = {
        ...(typeof sshCommand === "string" ? { sshCommand } : {}),
        ...(typeof note === "string" ? { note } : {}),
      };
    }
    return config;
  } catch {
    return {};
  }
}

/** Why a workspace could not be turned into something to run; the text is for the page. */
export type SshTargetRefusal = "not-an-ssh-command" | "not-a-recorded-endpoint";

/**
 * The session's workspace as a target to write to. The command must be `ssh …`
 * with literal words, and must be one the extension recorded: what a request
 * can reach is exactly the endpoints already in that config file.
 */
export function resolveSshTarget(workspace: SshWorkspace, config: SshRemoteConfig = readSshRemoteConfig()): SshTarget | { refusal: SshTargetRefusal } {
  const words = literalWords(workspace.command);
  const runner = words[0];
  if (words.length < 2 || runner === undefined || !/(^|[\\/])ssh(\.exe)?$/i.test(runner)) return { refusal: "not-an-ssh-command" };
  if (sshEndpointOf(workspace.command, config) === undefined) return { refusal: "not-a-recorded-endpoint" };
  return { ...workspace, endpoint: sshEndpointOf(workspace.command, config) ?? workspace.endpoint, argv: words };
}

/**
 * The remote folder an upload to `localDirectory` belongs in: the session's
 * recorded workspace, with the same mapping the extension applies to a path
 * under its local folder. Null when the folder is outside that workspace: the
 * upload has nothing to do with where the session works.
 */
export function remoteDirectoryFor(localDirectory: string, sessionCwd: string, remoteCwd: string): string | null {
  const local = stripTrailingSep(normalizeSeparators(localDirectory));
  const root = stripTrailingSep(normalizeSeparators(sessionCwd));
  if (!local || !root) return null;
  const remote = stripTrailingSep(remoteCwd.replace(/\\/g, "/"));
  if (!remote.startsWith("/")) return null;
  if (local === root) return remote;
  const prefix = `${root}/`;
  if (!local.startsWith(prefix)) return null;
  const relative = local.slice(prefix.length);
  if (!relative) return remote;
  return joinRemote(remote, relative);
}

/** Backslashes as separators, then no trailing one (a Windows root included). */
function normalizeSeparators(value: string): string {
  return value.replace(/\\/g, "/");
}

function stripTrailingSep(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

/** A remote path from a folder and a `/`-separated relative path. */
export function joinRemote(directory: string, uploadPath: string): string {
  const segments = uploadPath.split("/").filter((segment) => segment !== "" && segment !== ".");
  return `${stripTrailingSep(directory)}/${segments.map((segment) => segment.trim()).join("/")}`;
}

/** What an upload does with a path that is already there, as the file API says it. */
export type SshUploadStrategy = "error" | "overwrite" | "skip";

/**
 * The command the remote shell runs for one upload: the folders it needs, then
 * the bytes into the file. `error` refuses an existing path with
 * `SSH_CONFLICT_EXIT` and `skip` passes one with `SSH_SKIP_EXIT`, both before
 * `cat` reads anything, so nothing is ever written over a file. Paths are
 * quoted, never interpolated.
 */
export function remoteUploadCommand(remoteDirectory: string, uploadPath: string, strategy: SshUploadStrategy): string {
  const file = joinRemote(remoteDirectory, uploadPath);
  const dir = stripTrailingSep(file.slice(0, file.lastIndexOf("/"))) || "/";
  const write = `cat > ${quoteShellWord(file)}`;
  const gate = strategy === "overwrite"
    ? null
    : `test -e ${quoteShellWord(file)} && exit ${strategy === "skip" ? SSH_SKIP_EXIT : SSH_CONFLICT_EXIT} || `;
  return `mkdir -p ${quoteShellWord(dir)} && { ${gate ?? ""}${write}; }`;
}

/** A session id as the file API may accept it. */
export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value) && value.length <= 200;
}

/** How one pushed file ended, for the upload's response. */
export interface SshPushResult {
  outcome: "ok" | "exists" | "skipped" | "error";
  error?: string;
}

type Spawn = typeof spawn;

/**
 * Streams `bytes` into the remote file through `ssh`. The command is the
 * recorded one plus `BatchMode` (an endpoint needing a password fails here
 * rather than waiting for a prompt no one can answer) and a connect timeout.
 */
export function pushFileOverSsh(
  target: SshTarget,
  remoteCommand: string,
  bytes: Uint8Array,
  options: { spawnImpl?: Spawn; timeoutMs?: number } = {},
): Promise<SshPushResult> {
  const spawnImpl = options.spawnImpl ?? spawn;
  const timeoutMs = options.timeoutMs ?? SSH_PUSH_TIMEOUT_MS;
  return new Promise((resolve) => {
    let child: ReturnType<Spawn>;
    try {
      child = spawnImpl(target.argv[0] ?? "ssh", [
        ...target.argv.slice(1),
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=10",
        remoteCommand,
      ], { stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      resolve({ outcome: "error", error: errorMessage(error) });
      return;
    }

    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (result: SshPushResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ outcome: "error", error: `The SSH upload to ${target.endpoint} timed out` });
    }, timeoutMs);

    child.stderr?.on("data", (chunk: Buffer) => {
      const total = chunks.reduce((sum, part) => sum + part.length, 0);
      if (total < MAX_SSH_ERROR_BYTES) chunks.push(chunk.subarray(0, MAX_SSH_ERROR_BYTES - total));
    });
    child.on("error", (error: Error) => {
      finish({ outcome: "error", error: error.message.includes("ENOENT") ? "The ssh command is not available on this server" : errorMessage(error) });
    });
    child.on("close", (code) => {
      if (code === SSH_CONFLICT_EXIT) finish({ outcome: "exists" });
      else if (code === SSH_SKIP_EXIT) finish({ outcome: "skipped" });
      else if (code === 0) finish({ outcome: "ok" });
      else finish({ outcome: "error", error: sshErrorText(Buffer.concat(chunks).toString("utf8"), code, target.endpoint) });
    });

    const stdin = child.stdin;
    if (!stdin) {
      child.kill("SIGKILL");
      finish({ outcome: "error", error: "The SSH upload could not open its input" });
      return;
    }
    stdin.on("error", () => {
      // EPIPE when the remote command refused before reading everything: its
      // exit status says what happened, so let `close` answer.
    });
    stdin.end(bytes);
  });
}

function sshErrorText(stderr: string, code: number | null, endpoint: string): string {
  const line = stderr.trim().split("\n").filter(Boolean).pop() ?? "";
  const detail = line || `ssh exited with ${code ?? "a signal"}`;
  return `${detail} (${endpoint})`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
