import { readdirSync, readFileSync, readlinkSync, statSync } from "fs";
import { basename, isAbsolute, join, relative, resolve } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { invalidateSessionListCache, readSessionHeader } from "@/lib/session-reader";

export interface ExternalRunningSnapshot {
  /** Session ids currently held by another pi process (e.g. CLI or an RPC host such as Orca). */
  ids: string[];
  /** Latest on-disk mtimeMs for each externally held session file, so open views reload only on change. */
  mtimes: Record<string, number>;
}

/** Mutating commands that append to the session JSONL and must not race an external pi process. */
export const EXTERNAL_SESSION_BLOCKED_COMMANDS: ReadonlySet<string> = new Set([
  "prompt",
  "steer",
  "follow_up",
  "bash",
  "compact",
  "navigate_tree",
  "set_session_name",
  "set_model",
  "set_thinking_level",
]);

const SCAN_CACHE_TTL_MS = 1500;
const STANDARD_SESSION_FILE_RE = /^.+_([0-9a-fA-F]{8}-[0-9a-fA-F-]{27,})\.jsonl$/;

interface ExternalScanCache {
  at: number;
  byId: Map<string, { filePath: string; mtimeMs: number }>;
}

declare global {
  var __piExternalSessionsCache: ExternalScanCache | undefined;
  var __piExternalSessionMtimes: Map<string, number> | undefined;
  var __piExternalSessionIdByPath: Map<string, string> | undefined;
}

function defaultSessionsDir(): string {
  return resolve(join(getAgentDir(), "sessions"));
}

/**
 * Extracts a `.jsonl` session file path from a process `argv` when it passes
 * `--session <path>` or `--session=<path>` pointing inside `sessionsDir`.
 * Relative paths are resolved against `processCwd` (never pi-web's own cwd).
 */
export function extractSessionFileFromArgv(
  argv: readonly string[],
  sessionsDir: string,
  processCwd?: string | null,
): string | null {
  let candidate: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--session" && i + 1 < argv.length) {
      candidate = argv[i + 1];
      break;
    }
    if (arg.startsWith("--session=")) {
      candidate = arg.slice("--session=".length);
      break;
    }
  }
  if (!candidate || !candidate.endsWith(".jsonl")) return null;
  if (!isAbsolute(candidate) && !processCwd) return null;
  const normalizedRoot = resolve(sessionsDir);
  const resolved = isAbsolute(candidate) ? resolve(candidate) : resolve(processCwd!, candidate);
  const rel = relative(normalizedRoot, resolved);
  if (rel === "" || rel === ".." || rel.startsWith("..") || isAbsolute(rel)) return null;
  return resolved;
}

/**
 * Resolves the pi session id for a `.jsonl` path: uses the standard
 * `<timestamp>_<uuid>.jsonl` filename when present, else reads the session
 * header once and caches it by path.
 */
export function extractSessionIdFromFilePath(filePath: string): string | null {
  const match = STANDARD_SESSION_FILE_RE.exec(basename(filePath));
  if (match) return match[1];
  const cache = (globalThis.__piExternalSessionIdByPath ??= new Map());
  const cached = cache.get(filePath);
  if (cached) return cached;
  try {
    const header = readSessionHeader(filePath);
    if (header?.id) {
      cache.set(filePath, header.id);
      return header.id;
    }
  } catch {
    // Unreadable or disappearing file: treat as absent.
  }
  return null;
}

/**
 * Parses a NUL-separated `/proc/<pid>/cmdline` buffer into `argv` strings.
 */
export function parseProcCmdline(raw: Buffer | string): string[] {
  const text = typeof raw === "string" ? raw : raw.toString("utf8");
  if (!text) return [];
  const parts = text.split("\0");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/**
 * Scans `/proc` on Linux for external processes holding a `--session <path>`
 * inside `sessionsDir`. Safe no-op on non-Linux hosts or restricted `/proc`.
 */
export function scanProcForExternalSessions(
  sessionsDir: string,
  options?: { procDir?: string; selfPid?: number },
): Map<string, { filePath: string; mtimeMs: number }> {
  const found = new Map<string, { filePath: string; mtimeMs: number }>();
  const procDir = options?.procDir ?? "/proc";
  if (!options?.procDir && process.platform !== "linux") return found;

  const selfPid = String(options?.selfPid ?? process.pid);
  let entries: string[];
  try {
    entries = readdirSync(procDir);
  } catch {
    return found;
  }

  for (const entry of entries) {
    if (entry === selfPid || !/^\d+$/.test(entry)) continue;
    let raw: Buffer;
    try {
      raw = readFileSync(join(procDir, entry, "cmdline"));
    } catch {
      continue;
    }
    if (!raw.includes("--session")) continue;
    const argv = parseProcCmdline(raw);
    let filePath = extractSessionFileFromArgv(argv, sessionsDir);
    if (!filePath) {
      let procCwd: string | null = null;
      try {
        procCwd = readlinkSync(join(procDir, entry, "cwd"));
      } catch {
        // Process exited or cwd link is unreadable.
      }
      if (procCwd) filePath = extractSessionFileFromArgv(argv, sessionsDir, procCwd);
    }
    if (!filePath) continue;
    const sessionId = extractSessionIdFromFilePath(filePath);
    if (!sessionId || found.has(sessionId)) continue;
    try {
      const st = statSync(filePath);
      if (!st.isFile()) continue;
      found.set(sessionId, { filePath, mtimeMs: st.mtimeMs });
    } catch {
      // File not yet flushed or already deleted.
    }
  }

  return found;
}

function getCachedExternalScan(force = false): Map<string, { filePath: string; mtimeMs: number }> {
  const now = Date.now();
  const cached = globalThis.__piExternalSessionsCache;
  if (!force && cached && now - cached.at < SCAN_CACHE_TTL_MS) {
    return cached.byId;
  }
  const byId = scanProcForExternalSessions(defaultSessionsDir());
  globalThis.__piExternalSessionsCache = { at: now, byId };

  // When an externally held session's JSONL advances on disk (or stops being
  // held), invalidate pi-web's session list cache so the sidebar picks up the
  // latest modified timestamp and preview on its next poll.
  const previous = (globalThis.__piExternalSessionMtimes ??= new Map());
  let changed = false;
  for (const [id, info] of byId) {
    if (previous.get(id) !== info.mtimeMs) {
      changed = true;
      break;
    }
  }
  if (!changed && previous.size !== byId.size) changed = true;
  if (changed) {
    previous.clear();
    for (const [id, info] of byId) previous.set(id, info.mtimeMs);
    invalidateSessionListCache();
  }
  return byId;
}

/**
 * Returns session ids and latest file mtimes for sessions currently held by
 * external `pi` processes, excluding any session currently running in pi-web.
 */
export function getExternalRunningSessions(
  excludeIds?: Iterable<string>,
): ExternalRunningSnapshot {
  const excluded = excludeIds ? new Set(excludeIds) : null;
  const byId = getCachedExternalScan();
  const ids: string[] = [];
  const mtimes: Record<string, number> = {};
  for (const [id, info] of byId) {
    if (excluded?.has(id)) continue;
    ids.push(id);
    mtimes[id] = info.mtimeMs;
  }
  return { ids, mtimes };
}

/**
 * True when an external `pi` process currently holds `sessionId`'s JSONL file.
 */
export function isSessionHeldExternally(sessionId: string): boolean {
  return getCachedExternalScan().has(sessionId);
}
