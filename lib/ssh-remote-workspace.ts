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
//
// The write is meant to hold to the same file rules the local upload holds to,
// which is why the generated command walks the path itself (a link inside the
// workspace is refused, never followed) and makes the file with `set -C`
// (`noclobber`, i.e. `O_EXCL`): a path that is already there is decided by the
// open, not by a check that something else may undo a moment later.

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
/** What an endpoint is called when the record has no name the extension wrote. */
export const UNKNOWN_ENDPOINT_LABEL = "remote host";

// The statuses the generated remote commands leave, so the response can name a
// refused file the way the local upload names it instead of quoting a shell.
/** `error`: the path is already there. */
export const SSH_CONFLICT_EXIT = 17;
/** A link inside the workspace, or at the path itself: never followed. */
export const SSH_SYMLINK_EXIT = 18;
/** A part of the path is there but is not a folder. */
export const SSH_NOT_FOLDER_EXIT = 19;
/** `skip`: the path is already there, and is left alone. */
export const SSH_SKIP_EXIT = 20;
/** The folder could not be made. */
export const SSH_MKDIR_EXIT = 21;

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
function parseWorkspaceData(data: unknown): { command: string; cwd: string } | undefined {
  if (!isPlainObject(data) || data.version !== SSH_REMOTE_ENTRY_VERSION || data.connected !== true) return undefined;
  const { command, cwd, routeRemoteTools } = data;
  if (typeof command !== "string" || !command.trim()) return undefined;
  if (typeof cwd !== "string" || !cwd.trim()) return undefined;
  // Tunnel mode forwards ports and leaves pi's tools local: an upload belongs
  // on this machine there, so only a routed workspace counts.
  if (routeRemoteTools === false) return undefined;
  return { command, cwd };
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
    // The endpoint label is the extension's key for the command it recorded, so
    // it comes from the same config the target is checked against. A command
    // with no such key gets a neutral word, never the command itself: the label
    // goes to the page, and a command line can hold identity and proxy options.
    const endpoint = sshEndpointOf(parsed.command, config) ?? (hostOf(parsed.command) || UNKNOWN_ENDPOINT_LABEL);
    return { endpoint, command: parsed.command, cwd: parsed.cwd };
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
 * `user@host` read off the command line for display, when the config has no key
 * for it: the first word that is neither an option nor an option's value. Empty
 * when the command holds no literal word to name it by.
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
  return "";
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
  const endpoint = sshEndpointOf(workspace.command, config);
  if (endpoint === undefined) return { refusal: "not-a-recorded-endpoint" };
  return { ...workspace, endpoint, argv: words };
}

/** A session to write into: the target, and the folder it started in here. */
export interface RemoteWorkspaceTarget {
  target: SshTarget;
  /** The session's own folder on this machine, the one the panel shows. */
  sessionCwd: string;
}

/**
 * What a session's own record says about where its files belong.
 *
 * `local` — nothing recorded: write here, as always.
 * `remote` — write there.
 * `refusal` — a workspace was recorded that this server cannot write to. It is
 * never written here instead: that is the file the session cannot see, which is
 * the thing this feature exists to stop.
 */
export type RemoteUploadDecision =
  | { kind: "local" }
  | { kind: "refusal"; reason: string }
  | { kind: "remote"; workspace: RemoteWorkspaceTarget };

/**
 * The decision, from what the caller read: the session's entries (live wrapper
 * or file) and the folder its header records. Pure, so every branch of it is
 * testable without a session to read.
 */
export function decideRemoteUpload(
  entries: readonly SessionEntry[],
  sessionCwd: string | undefined,
  config: SshRemoteConfig = readSshRemoteConfig(),
): RemoteUploadDecision {
  const workspace = readSessionSshWorkspace(entries, config);
  if (!workspace) return { kind: "local" };
  if (!sessionCwd) {
    return { kind: "refusal", reason: "This session's own folder is not recorded, so its SSH workspace cannot be mapped." };
  }
  const target = resolveSshTarget(workspace, config);
  if ("refusal" in target) return { kind: "refusal", reason: sshTargetRefusalText(target.refusal) };
  return { kind: "remote", workspace: { target, sessionCwd } };
}

/** Text for the page about an endpoint that cannot be written to. */
export function sshTargetRefusalText(refusal: SshTargetRefusal): string {
  return refusal === "not-a-recorded-endpoint"
    ? "This session's SSH endpoint is not in the extension's saved endpoints, so Pi Web will not write to it."
    : "This session's SSH command is not a plain `ssh …` command, so Pi Web cannot write to its workspace.";
}

/** Backslashes as separators, then no trailing one (a Windows root included). */
function normalizeSeparators(value: string): string {
  return value.replace(/\\/g, "/");
}

function stripTrailingSep(value: string): string {
  return value.length > 1 ? value.replace(/\/+$/, "") : value;
}

/** Paths on this machine are compared the way this machine's disk compares them. */
function sameLocalPath(a: string, b: string): boolean {
  return process.platform === "win32" || process.platform === "darwin"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

/**
 * The path a folder really is, following links as far as the disk answers and
 * keeping the rest of the name as written: a folder of an upload that has not
 * been made yet still has to compare equal to its parent.
 */
function realLocalPath(value: string): string | null {
  const missing: string[] = [];
  let current = value;
  for (;;) {
    try {
      const real = stripTrailingSep(normalizeSeparators(fs.realpathSync(current)));
      return missing.length === 0 ? real : `${real}/${missing.join("/")}`;
    } catch {
      const parent = current.includes("/") ? current.slice(0, current.lastIndexOf("/")) : "";
      const name = current.slice(parent.length + 1);
      if (!parent || !name) return null;
      missing.unshift(name);
      current = parent;
    }
  }
}

/**
 * `directory` as a path inside `root`, `/`-separated and empty for the root
 * itself; null when it is outside it. The route hands over the folder after its
 * links have been resolved while the session recorded the path as typed, and a
 * Windows disk does not care about case, so a plain string prefix is not
 * enough: equal folders are found by asking the disk what each one really is.
 */
export function localPathInside(directory: string, root: string): string | null {
  const dir = stripTrailingSep(normalizeSeparators(directory));
  const base = stripTrailingSep(normalizeSeparators(root));
  if (!dir || !base) return null;
  const inside = (a: string, b: string): string | null => {
    if (sameLocalPath(a, b)) return "";
    const prefix = `${b}/`;
    return a.length > prefix.length && a.startsWith(prefix) ? a.slice(prefix.length) : null;
  };
  const direct = inside(dir, base);
  if (direct !== null) return direct;
  const dirReal = realLocalPath(dir);
  const baseReal = realLocalPath(base);
  if (dirReal === null || baseReal === null) return null;
  return inside(dirReal, baseReal);
}

/**
 * The remote folder an upload to `localDirectory` belongs in: the session's
 * recorded workspace, with the same mapping the extension applies to a path
 * under its local folder. Null when the folder is outside that workspace: the
 * upload has nothing to do with where the session works.
 */
export function remoteDirectoryFor(localDirectory: string, sessionCwd: string, remoteCwd: string): string | null {
  const remote = stripTrailingSep(normalizeSeparators(remoteCwd));
  if (!remote.startsWith("/")) return null;
  const inside = localPathInside(localDirectory, sessionCwd);
  if (inside === null) return null;
  return inside === "" ? remote : joinRemote(remote, inside);
}

/**
 * A remote path from a folder and a `/`-separated relative path. The segments
 * are kept exactly as they were validated: trimming would turn ` ../x` into
 * `../x`, and would quietly rename a file whose name has a space at either end.
 * `validateUploadPaths()` rejects `.` and `..` segments; the check here is a
 * second one, so a caller that forgot it still cannot leave the folder.
 */
export function joinRemote(directory: string, uploadPath: string): string | null {
  const segments = uploadPath.split("/").filter((segment) => segment !== "");
  if (segments.some((segment) => segment === "." || segment === "..")) return null;
  return `${stripTrailingSep(directory)}/${segments.join("/")}`;
}

/** What an upload does with a path that is already there, as the file API says it. */
export type SshUploadStrategy = "error" | "overwrite" | "skip";

/** The walk's words, one folder segment at a time, each its own quoted word. */
function remoteWalkCommand(remoteDirectory: string, segments: readonly string[]): string {
  const parts = [`d=${quoteShellWord(stripTrailingSep(remoteDirectory))}`];
  for (const segment of segments) {
    parts.push(`d="$d"/${quoteShellWord(segment)}`);
    // A link inside the workspace is refused, never followed: it is what would
    // let one upload write outside the recorded folder. Same rule as the local
    // `prepareUploadDestination()`.
    parts.push(`if [ -L "$d" ]; then exit ${SSH_SYMLINK_EXIT}; fi`);
    parts.push(`if [ -e "$d" ] && [ ! -d "$d" ]; then exit ${SSH_NOT_FOLDER_EXIT}; fi`);
    parts.push(`if [ ! -d "$d" ]; then mkdir "$d" 2>/dev/null || [ -d "$d" ] || exit ${SSH_MKDIR_EXIT}; fi`);
  }
  return parts.join("; ");
}

/** The file the walk arrives at, and the link check for the path itself. */
function remoteFileTail(): string {
  return 'f="$d"; if [ -L "$f" ]; then exit ' + SSH_SYMLINK_EXIT + "; fi";
}

/**
 * The command the remote shell runs for one upload: the folders it needs, then
 * the bytes into the file.
 *
 * `error` and `skip` make the file with `set -C` (`noclobber` is `O_EXCL`), so
 * "already there" is decided by the open itself and two uploads cannot both
 * pass a check and then truncate each other; the created file is then the one
 * written. The statuses 17 and 20 say which rule stopped or allowed the write.
 * Paths are quoted words, never interpolated into the command.
 */
export function remoteUploadCommand(remoteDirectory: string, uploadPath: string, strategy: SshUploadStrategy): string | null {
  const segments = uploadPath.split("/").filter((segment) => segment !== "");
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) return null;
  const walk = remoteWalkCommand(remoteDirectory, segments.slice(0, -1));
  const into = `d="$d"/${quoteShellWord(segments[segments.length - 1])}`;
  const write = strategy === "overwrite"
    // Replacing is what the local upload does to a plain file it owns: truncate
    // and write. A link at the path left already, and a folder is no file.
    ? `if [ -d "$f" ]; then exit ${SSH_NOT_FOLDER_EXIT}; fi; cat > "$f"`
    : // The open decides. A failure means the path is there, which is exactly
      // the case `error` refuses and `skip` leaves alone.
      `( set -C; : > "$f" ) || exit ${strategy === "skip" ? SSH_SKIP_EXIT : SSH_CONFLICT_EXIT}; cat > "$f"`;
  return `set -u; ${walk}; ${into}; ${remoteFileTail()}; ${write}`;
}

/**
 * The command that says, for each path, what is already there, so an upload can
 * be asked about before anything is sent — the remote answer to the local
 * `inspectUploadTargets()`. One line per path that exists: `e` a file, `d` a
 * folder, `l` a link, then the path's number.
 */
export function remoteInspectCommand(remoteDirectory: string, uploadPaths: readonly string[]): string | null {
  const parts = ["set -u"];
  uploadPaths.forEach((uploadPath, index) => {
    const file = joinRemote(remoteDirectory, uploadPath);
    if (file === null) return;
    const word = quoteShellWord(file);
    parts.push(`if [ -L ${word} ]; then echo "l ${index}"; elif [ -d ${word} ]; then echo "d ${index}"; elif [ -e ${word} ]; then echo "e ${index}"; fi`);
  });
  return parts.join("; ");
}

/** The lines back from `remoteInspectCommand()`, as the file API reports them. */
export function parseRemoteInspection(output: string, uploadPaths: readonly string[]): { conflicts: string[]; nonReplaceable: string[] } {
  const conflicts: string[] = [];
  const nonReplaceable: string[] = [];
  for (const line of output.split("\n")) {
    const match = /^([edl]) (\d+)$/.exec(line.trim());
    if (!match) continue;
    const uploadPath = uploadPaths[Number(match[2])];
    if (uploadPath === undefined) continue;
    conflicts.push(uploadPath);
    // A folder or a link is not a file to replace, as locally.
    if (match[1] !== "e") nonReplaceable.push(uploadPath);
  }
  return { conflicts, nonReplaceable };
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

/** What a command run on the far machine gave back. */
export interface SshRunResult {
  outcome: "ok" | "exists" | "skipped" | "error";
  stdout: string;
  error?: string;
}

type Spawn = typeof spawn;

interface SshRunOptions {
  spawnImpl?: Spawn;
  timeoutMs?: number;
  /** Bytes to send to the command's stdin; without them nothing is written. */
  stdin?: Uint8Array;
}

/**
 * Runs one command on the far machine through `ssh`: the recorded command plus
 * `BatchMode` (an endpoint needing a password fails here rather than waiting
 * for a prompt no one can answer) and a connect timeout. No shell on this side,
 * so the command is one word of the argument list.
 */
export function runOverSsh(target: SshTarget, remoteCommand: string, options: SshRunOptions = {}): Promise<SshRunResult> {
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
      ], { stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ outcome: "error", stdout: "", error: errorMessage(error) });
      return;
    }

    const out: Buffer[] = [];
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (result: SshRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ outcome: "error", stdout: "", error: `The SSH upload to ${target.endpoint} timed out` });
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      const total = out.reduce((sum, part) => sum + part.length, 0);
      if (total < MAX_SSH_ERROR_BYTES) out.push(chunk.subarray(0, MAX_SSH_ERROR_BYTES - total));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const total = chunks.reduce((sum, part) => sum + part.length, 0);
      if (total < MAX_SSH_ERROR_BYTES) chunks.push(chunk.subarray(0, MAX_SSH_ERROR_BYTES - total));
    });
    child.on("error", (error: Error) => {
      finish({
        outcome: "error",
        stdout: "",
        error: error.message.includes("ENOENT") ? "The ssh command is not available on this server" : errorMessage(error),
      });
    });
    child.on("close", (code) => {
      const stdout = Buffer.concat(out).toString("utf8");
      if (code === 0) finish({ outcome: "ok", stdout });
      else if (code === SSH_CONFLICT_EXIT) finish({ outcome: "exists", stdout });
      else if (code === SSH_SKIP_EXIT) finish({ outcome: "skipped", stdout });
      else if (code === SSH_SYMLINK_EXIT) finish({ outcome: "error", stdout, error: "A folder of the remote path, or the file itself, is a link" });
      else if (code === SSH_NOT_FOLDER_EXIT) finish({ outcome: "error", stdout, error: "A part of the remote path is there but is not a folder" });
      else if (code === SSH_MKDIR_EXIT) finish({ outcome: "error", stdout, error: `The remote folder could not be created (${target.endpoint})` });
      else finish({ outcome: "error", stdout, error: sshErrorText(Buffer.concat(chunks).toString("utf8"), code, target.endpoint) });
    });

    if (options.stdin !== undefined) {
      const stdin = child.stdin;
      if (!stdin) {
        child.kill("SIGKILL");
        finish({ outcome: "error", stdout: "", error: "The SSH upload could not open its input" });
        return;
      }
      stdin.on("error", () => {
        // EPIPE when the remote command refused before reading everything: its
        // exit status says what happened, so let `close` answer.
      });
      stdin.end(options.stdin);
    }
  });
}

/** Streams `bytes` into the remote file with one `ssh` connection. */
export async function pushFileOverSsh(
  target: SshTarget,
  remoteCommand: string,
  bytes: Uint8Array,
  options: { spawnImpl?: Spawn; timeoutMs?: number } = {},
): Promise<SshPushResult> {
  const run = await runOverSsh(target, remoteCommand, { ...options, stdin: bytes });
  return run.outcome === "error" ? { outcome: "error", error: run.error } : { outcome: run.outcome };
}

function sshErrorText(stderr: string, code: number | null, endpoint: string): string {
  const line = stderr.trim().split("\n").filter(Boolean).pop() ?? "";
  const detail = line || `ssh exited with ${code ?? "a signal"}`;
  return `${detail} (${endpoint})`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
