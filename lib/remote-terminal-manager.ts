import { randomUUID } from "crypto";
import type { ClientChannel } from "ssh2";
import { clearTerminalInputWriters, type TerminalInputState } from "./terminal-input-order";
import {
  appendTerminalOutput,
  replayTerminalOutput,
  terminalDimension,
  TERMINAL_RECONNECT_MS,
  writeTerminalInOrder as writeTerminalInputInOrder,
} from "./terminal-session";
import type { TerminalEvent } from "./terminal-manager";
import type { RemoteRuntime } from "./remote-connection";

type RemoteTerminalListener = (event: TerminalEvent) => void;

interface RemoteTerminalRecord {
  id: string;
  sessionId: string;
  runtime: RemoteRuntime;
  channel: ClientChannel;
  cwd: string;
  listeners: Set<RemoteTerminalListener>;
  backlog: string;
  offset: number;
  exited: boolean;
  exitCode: number | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  cleanupAt: number | null;
  inputWriters?: Map<string, TerminalInputState>;
}

declare global {
  // eslint-disable-next-line no-var
  var __piWebRemoteTerminals: Map<string, RemoteTerminalRecord> | undefined;
}

function registry(): Map<string, RemoteTerminalRecord> {
  if (!globalThis.__piWebRemoteTerminals) {
    globalThis.__piWebRemoteTerminals = new Map();
    const shutdown = () => {
      for (const record of globalThis.__piWebRemoteTerminals!.values()) {
        try { record.channel.signal("KILL"); } catch { /* ignore */ }
        try { record.channel.end(); } catch { /* ignore */ }
      }
      globalThis.__piWebRemoteTerminals!.clear();
    };
    process.once("exit", shutdown);
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
  return globalThis.__piWebRemoteTerminals;
}

function emit(record: RemoteTerminalRecord, event: TerminalEvent) {
  for (const listener of record.listeners) {
    try { listener(event); } catch { /* listener failed */ }
  }
}

function scheduleCleanup(id: string, record: RemoteTerminalRecord) {
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
  record.cleanupTimer = null;
  record.cleanupAt = null;
  if (record.listeners.size > 0) return;
  record.cleanupAt = Date.now() + TERMINAL_RECONNECT_MS;
  record.cleanupTimer = setTimeout(() => {
    if (record.listeners.size === 0) killRemoteTerminal(id);
  }, TERMINAL_RECONNECT_MS);
  record.cleanupTimer.unref?.();
}

export async function createRemoteTerminal(
  sessionId: string,
  runtime: RemoteRuntime,
  cwd: string,
  cols: number,
  rows: number,
  id: string = randomUUID(),
): Promise<string> {
  const channel = await runtime.client.openShell(cwd, terminalDimension(cols, 80), terminalDimension(rows, 24));
  const record: RemoteTerminalRecord = {
    id,
    sessionId,
    runtime,
    channel,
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
  scheduleCleanup(id, record);

  const onData = (data: Buffer) => {
    const text = data.toString("utf8");
    appendTerminalOutput(record, text);
    emit(record, { type: "output", data: text, offset: record.offset });
  };
  channel.on("data", onData);
  channel.stderr?.on("data", onData);
  channel.on("close", (code?: number) => {
    if (record.exited) return;
    if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
    record.cleanupTimer = null;
    record.cleanupAt = null;
    record.exited = true;
    record.exitCode = typeof code === "number" ? code : 0;
    if (record.inputWriters) clearTerminalInputWriters(record.inputWriters);
    emit(record, { type: "exit", exitCode: record.exitCode });
    scheduleCleanup(id, record);
  });
  channel.on("error", () => {
    if (record.exited) return;
    record.exited = true;
    record.exitCode = 1;
    if (record.inputWriters) clearTerminalInputWriters(record.inputWriters);
    emit(record, { type: "exit", exitCode: 1 });
    scheduleCleanup(id, record);
  });
  return id;
}

export function hasRemoteTerminal(id: string): boolean {
  return registry().has(id);
}

export function getRemoteTerminalCwd(id: string): string | undefined {
  return registry().get(id)?.cwd;
}

export function subscribeRemoteTerminal(
  id: string,
  listener: RemoteTerminalListener,
  after?: number,
): { output: Extract<TerminalEvent, { type: "output" }>; exited: boolean; exitCode: number | null; unsubscribe: () => void } | null {
  const record = registry().get(id);
  if (!record) return null;
  record.listeners.add(listener);
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
  record.cleanupTimer = null;
  record.cleanupAt = null;
  const replay = replayTerminalOutput(record.backlog, record.offset, after);
  return {
    output: { type: "output", ...replay },
    exited: record.exited,
    exitCode: record.exitCode,
    unsubscribe: () => {
      record.listeners.delete(listener);
      scheduleCleanup(id, record);
    },
  };
}

export function writeRemoteTerminal(id: string, data: string): boolean {
  const record = registry().get(id);
  if (!record || record.exited) return false;
  record.channel.write(data);
  return true;
}

export async function writeRemoteTerminalInOrder(id: string, writerId: string, seq: number, data: string): Promise<boolean | null> {
  const record = registry().get(id);
  if (!record) return null;
  return writeTerminalInputInOrder(record, (input) => { record.channel.write(input); }, writerId, seq, data, () => hasRemoteTerminal(id));
}

export function resizeRemoteTerminal(id: string, cols: number, rows: number): boolean {
  const record = registry().get(id);
  if (!record || record.exited) return false;
  record.channel.setWindow(terminalDimension(rows, 24), terminalDimension(cols, 80), 0, 0);
  return true;
}

export function killRemoteTerminal(id: string): boolean {
  const record = registry().get(id);
  if (!record) return false;
  if (record.inputWriters) clearTerminalInputWriters(record.inputWriters);
  if (record.cleanupTimer) clearTimeout(record.cleanupTimer);
  record.cleanupAt = null;
  registry().delete(id);
  if (!record.exited) {
    record.exited = true;
    try { record.channel.signal("HUP"); } catch { /* ignore */ }
    try { record.channel.close(); } catch { /* ignore */ }
  }
  emit(record, { type: "closed" });
  record.listeners.clear();
  return true;
}
