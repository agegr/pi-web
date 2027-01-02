import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { existsSync } from "fs";
import { readFile } from "fs/promises";
import { homedir, userInfo } from "os";
import { dirname, join } from "path";
import type { IPty } from "node-pty";
import { getPowerShellConfig } from "@earendil-works/pi-coding-agent";
import { samePath } from "./paths";
import { sanitizeProjectCommandEnvironment } from "./project-command-env";
import { clearTerminalInputWriters, orderedTerminalInput, type TerminalInputState } from "./terminal-input-order";
import type { DebugServerGlobal } from "./debug-types";

export type TerminalEvent =
  | { type: "output"; data: string; offset: number; reset?: boolean }
  | { type: "exit"; exitCode: number }
  | { type: "closed" };

type TerminalListener = (event: TerminalEvent) => void;

interface TerminalRecord {
  pty: IPty;
  cwd: string;
  listeners: Set<TerminalListener>;
  /** The newest output, up to twice MAX_BACKLOG; a new stream replays the last MAX_BACKLOG of it. */
  backlog: string;
  offset: number;
  exited: boolean;
  exitCode: number | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  /**
   * For the debug panel: when `cleanupTimer` removes the shell; null while no cleanup is armed
   * (a stream is attached). A record created before a hot reload has none.
   */
  cleanupAt?: number | null;
  /** Each page's input, by its writer's id. A record created before a hot reload has none. */
  inputWriters?: Map<string, TerminalInputState>;
}

declare global {
  var __piWebTerminals: Map<string, TerminalRecord> | undefined;
}

// ponytail: bounded replay; use terminal serialization if full-screen snapshots become necessary.
const MAX_BACKLOG = 128 * 1024;
export const TERMINAL_RECONNECT_MS = 120_000;

/**
 * Whether the shell is running a program in the foreground: a pty's foreground process group
 * (tpgid) is the shell's own at a prompt, and the command's while one runs. The shell's children
 * are no measure of that: a prompt theme may keep a helper running beside an idle prompt
 * (powerlevel10k's gitstatusd, zsh-async workers), and such a shell would never be closed. So a
 * background or stopped job does not count either. Linux has tpgid in /proc; macOS has `ps`.
 * Windows has neither, and there the answer is always no, so a terminal closes as before.
 */
async function runsForegroundProgram(shellPid: number): Promise<boolean> {
  if (process.platform === "win32") return false;
  // A pty's shell leads its session, so its process group has its pid.
  const foreign = (tpgid: number) => tpgid > 0 && tpgid !== shellPid;
  try {
    // "pid (comm) state ppid pgrp session tty_nr tpgid …", and comm may hold spaces and brackets.
    const stat = await readFile(`/proc/${shellPid}/stat`, "utf8");
    return foreign(Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[5]));
  } catch {
    // Not Linux.
  }
  return new Promise((resolve) => {
    execFile("ps", ["-o", "tpgid=", "-p", String(shellPid)], { timeout: 5000 }, (error, stdout) => resolve(!error && foreign(Number(stdout.trim()))));
  });
}

/** Replaceable in tests. */
export const terminalChecks = { runsForegroundProgram };

function registry(): Map<string, TerminalRecord> {
  if (!globalThis.__piWebTerminals) {
    globalThis.__piWebTerminals = new Map();
    const shutdown = () => {
      for (const id of globalThis.__piWebTerminals!.keys()) killTerminal(id, true);
    };
    process.once("exit", shutdown);
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
  return globalThis.__piWebTerminals;
}

/**
 * A new terminal's environment: the server's own, without the host runtime
 * variables agent bash drops (ADR 0001: the PORT Next.js writes, NODE_ENV,
 * NEXT_*, the web login password), as a UTF-8 color terminal.
 */
export function shellEnvironment(
  processEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  const sanitized = sanitizeProjectCommandEnvironment(processEnv, platform);
  for (const [key, value] of Object.entries(sanitized)) {
    if (value !== undefined) env[key] = value;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  // Windows shells (Git Bash / MSYS2, cmd, PowerShell) otherwise inherit the
  // system ANSI codepage (e.g. GBK on zh-CN) and mangle non-ASCII filenames.
  if (!processEnv.LANG && !processEnv.LC_ALL && !processEnv.LC_CTYPE) env.LANG = "C.UTF-8";
  return env;
}

/**
 * The account's own shell, for a server started without SHELL (a root systemd service, cron, a
 * container). `/bin/sh` is often dash, which has no line editing: an arrow key prints `^[[A`.
 * Null for an account without an entry (a container's `--user 1234`) or without a login.
 */
function accountShell(): string | null {
  try {
    const shell = userInfo().shell;
    return shell && !/\/(?:nologin|false)$/.test(shell) ? shell : null;
  } catch {
    return null;
  }
}

/**
 * A new terminal's shell. Windows: PowerShell as pi's `powershell` tool resolves it (PowerShell 7,
 * then Windows PowerShell; `where` keeps a Store install's WindowsApps alias), else ComSpec / cmd.
 * Elsewhere: SHELL, then the account's shell, then /bin/sh.
 */
export function terminalShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  powerShell: () => { shell: string } = getPowerShellConfig,
  account: () => string | null = accountShell,
): { file: string; args: string[] } {
  if (platform !== "win32") return { file: env.SHELL || account() || "/bin/sh", args: ["-l"] };
  try {
    return { file: powerShell().shell, args: [] };
  } catch {
    return { file: env.ComSpec ?? "cmd.exe", args: [] };
  }
}

function emit(record: TerminalRecord, event: TerminalEvent): void {
  for (const listener of record.listeners) listener(event);
}

function scheduleCleanup(id: string, record: TerminalRecord): void {
  if (record.cleanupTimer || record.listeners.size || registry().get(id) !== record) return;
  record.cleanupAt = Date.now() + TERMINAL_RECONNECT_MS;
  record.cleanupTimer = setTimeout(() => void expire(id, record), TERMINAL_RECONNECT_MS);
  record.cleanupTimer.unref?.();
}

/**
 * No stream for TERMINAL_RECONNECT_MS. A shell at its prompt is closed; one still running a
 * program in the foreground (a dev server, a build) is kept, and looked at again after the same time.
 */
async function expire(id: string, record: TerminalRecord): Promise<void> {
  record.cleanupTimer = null;
  record.cleanupAt = null;
  const busy = !record.exited && await terminalChecks.runsForegroundProgram(record.pty.pid);
  // A stream may have come back, or the terminal been closed, while the check ran.
  if (record.listeners.size || record.cleanupTimer || registry().get(id) !== record) return;
  if (busy) scheduleCleanup(id, record);
  else killTerminal(id);
}

function dimension(value: number, fallback: number): number {
  return Math.min(1000, Math.max(2, Number.isFinite(value) ? Math.floor(value) : fallback));
}

/** `text.slice(start)` without starting on the trailing half of a surrogate pair. */
function sliceFrom(text: string, start: number): string {
  let from = Math.max(0, start);
  if (from < text.length) {
    const code = text.charCodeAt(from);
    if (code >= 0xdc00 && code <= 0xdfff) from += 1;
  }
  return text.slice(from);
}

/** Linux without glibc (Alpine). */
function isMusl(): boolean {
  if (process.platform !== "linux") return false;
  const { report } = process as { report: NodeJS.ProcessReport & { excludeNetwork?: boolean } };
  const { excludeNetwork } = report;
  // Without this the report looks up a host name for every open socket.
  report.excludeNetwork = true;
  try {
    return !(report.getReport() as { header: { glibcVersionRuntime?: string } }).header.glibcVersionRuntime;
  } finally {
    report.excludeNetwork = excludeNetwork;
  }
}

/**
 * Whether node-pty was compiled on this machine; it prefers that build to its prebuilt binary.
 * Looked up from the server's folder, the package root. `createRequire` comes from
 * getBuiltinModule() because Turbopack turns an imported one's `resolve()` into a module id.
 */
function hasOwnPtyBuild(): boolean {
  const { createRequire } = process.getBuiltinModule("module");
  const root = dirname(createRequire(join(process.cwd(), "package.json")).resolve("node-pty/package.json"));
  return existsSync(join(root, "build", "Release", "pty.node"));
}

export function createTerminal(cwd: string, cols: number, rows: number, id: string = randomUUID()): string {
  const existing = registry().get(id);
  if (existing) {
    if (!samePath(existing.cwd, cwd)) throw new Error("Terminal belongs to a different workspace");
    return id;
  }
  let spawn: typeof import("node-pty").spawn;
  const musl = isMusl();
  try {
    // With a glibc compatibility layer (gcompat) the prebuilt binary loads, then takes the whole
    // server down with a segmentation fault at the first spawn, which nothing here could catch.
    if (musl && !hasOwnPtyBuild()) throw new Error("node-pty's prebuilt binary needs glibc, and this system uses musl");
    // Load inside creation so native module failures reach the API's JSON error handler.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ({ spawn } = require("node-pty") as typeof import("node-pty"));
  } catch (error) {
    throw new Error(
      `Cannot load the node-pty native terminal module for ${process.platform}-${process.arch}. ` +
      "The binary may be missing or incompatible. In the pi-web installation directory " +
      "(the npx cache directory when using npx), run: npm rebuild node-pty --build-from-source --ignore-scripts=false --foreground-scripts. " +
      (musl
        ? "On Alpine, install build tools first: apk add python3 make g++. "
        : "On Debian/Ubuntu, install build tools first: sudo apt-get install -y python3 build-essential. ") +
      `Then restart pi-web. Original error: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const shell = terminalShell();
  const pty = spawn(shell.file, shell.args, {
    name: "xterm-256color",
    cols: dimension(cols, 80),
    rows: dimension(rows, 24),
    cwd: cwd || homedir(),
    env: shellEnvironment(),
  });
  const record: TerminalRecord = {
    pty,
    cwd,
    listeners: new Set(),
    backlog: "",
    offset: 0,
    exited: false,
    exitCode: null,
    cleanupTimer: null,
    cleanupAt: null,
  };
  registry().set(id, record);
  // Includes creations whose response or initial SSE connection never arrives.
  scheduleCleanup(id, record);

  pty.onData((data) => {
    record.backlog += data;
    // Cut back once it has doubled, not on every chunk: each cut copies the whole replay.
    if (record.backlog.length > 2 * MAX_BACKLOG) record.backlog = sliceFrom(record.backlog, record.backlog.length - MAX_BACKLOG);
    record.offset += data.length;
    emit(record, { type: "output", data, offset: record.offset });
  });
  pty.onExit(({ exitCode }) => {
    if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
    record.cleanupTimer = null;
    record.cleanupAt = null;
    record.exited = true;
    record.exitCode = exitCode;
    if (record.inputWriters) clearTerminalInputWriters(record.inputWriters);
    emit(record, { type: "exit", exitCode });
    scheduleCleanup(id, record);
  });
  return id;
}

export function hasTerminal(id: string): boolean {
  return registry().has(id);
}

export function getTerminalCwd(id: string): string | undefined {
  return registry().get(id)?.cwd;
}

/**
 * Counts for the debug panel. Reads the map as it is: `registry()` would create it and install
 * the process handlers, and nothing here touches a timer or a stream. A record from before a hot
 * reload has no `cleanupAt` and adds no deadline.
 */
export function getTerminalStats(now = Date.now()): DebugServerGlobal["terminals"] {
  const stats: DebugServerGlobal["terminals"] = { count: 0, listeners: 0, detached: 0, exited: 0, nextCleanupAt: null };
  const terminals = globalThis.__piWebTerminals;
  if (!(terminals instanceof Map)) return stats;
  for (const record of terminals.values()) {
    const listeners = record.listeners?.size ?? 0;
    stats.count += 1;
    stats.listeners += listeners;
    if (listeners === 0) stats.detached += 1;
    if (record.exited) stats.exited += 1;
    const cleanupAt = record.cleanupAt;
    if (typeof cleanupAt !== "number") continue;
    // A deadline already passed fires on the next turn of the loop.
    const due = Math.max(cleanupAt, now);
    if (stats.nextCleanupAt === null || due < stats.nextCleanupAt) stats.nextCleanupAt = due;
  }
  return stats;
}

export function subscribeTerminal(
  id: string,
  listener: TerminalListener,
  after?: number,
): { output: Extract<TerminalEvent, { type: "output" }>; exited: boolean; exitCode: number | null; unsubscribe: () => void } | null {
  const record = registry().get(id);
  if (!record) return null;
  record.listeners.add(listener);
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
  record.cleanupTimer = null;
  record.cleanupAt = null;
  const backlog = sliceFrom(record.backlog, record.backlog.length - MAX_BACKLOG);
  const start = record.offset - backlog.length;
  const reset = after === undefined || after < start || after > record.offset;
  return {
    output: {
      type: "output",
      data: reset ? backlog : sliceFrom(backlog, after - start),
      offset: record.offset,
      reset,
    },
    exited: record.exited,
    exitCode: record.exitCode,
    unsubscribe: () => {
      record.listeners.delete(listener);
      scheduleCleanup(id, record);
    },
  };
}

export function writeTerminal(id: string, data: string): boolean {
  const record = registry().get(id);
  if (!record || record.exited) return false;
  record.pty.write(data);
  return true;
}

/** `writeTerminal()` for input that waits its turn: false when it was refused, null when there is no shell to type into. */
export async function writeTerminalInOrder(id: string, writerId: string, seq: number, data: string): Promise<boolean | null> {
  const record = registry().get(id);
  if (!record || record.exited) return null;
  record.inputWriters ??= new Map();
  if (await orderedTerminalInput(record.inputWriters, writerId, seq, data, (input) => record.pty.write(input))) return true;
  // The shell may have ended, or the terminal been closed, while this was held.
  return record.exited || !hasTerminal(id) ? null : false;
}

export function resizeTerminal(id: string, cols: number, rows: number): boolean {
  const record = registry().get(id);
  if (!record || record.exited) return false;
  record.pty.resize(dimension(cols, 80), dimension(rows, 24));
  return true;
}

export function killTerminal(id: string, force = false): boolean {
  const record = registry().get(id);
  if (!record) return false;
  if (record.inputWriters) clearTerminalInputWriters(record.inputWriters);
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
  record.cleanupAt = null;
  registry().delete(id);
  if (!record.exited) {
    // node-pty on Windows throws for any signal, possibly later in a deferred
    // callback, and its plain kill() already ends the console's processes.
    if (process.platform === "win32") {
      record.pty.kill();
    } else {
      record.pty.kill(force ? "SIGKILL" : undefined);
    }
    // A shell may trap SIGHUP; explicit close and lease expiry must still finish.
    if (!force && process.platform !== "win32") {
      record.cleanupTimer = setTimeout(() => {
        if (!record.exited) record.pty.kill("SIGKILL");
      }, 2000);
      record.cleanupTimer.unref?.();
    }
  }
  emit(record, { type: "closed" });
  record.listeners.clear();
  return true;
}
