// A session picked in the sidebar opens from the view cache (lib/session-view-cache.ts):
// its first history window is read before the chat switches to it, so the chat
// mounts with its messages instead of a "Loading session..." frame. The old
// session stays on screen while the read runs, at most SELECT_WAIT_MS.

import { fetchWithEarlyRead } from "./early-reads";
import { peekSessionViewSnapshot, setSessionViewSnapshot, type SessionViewSnapshot } from "./session-view-cache";
import type { AgentMessage, SessionInfo } from "./types";

/** Longest a pick keeps the old session on screen while its view is read. */
export const SELECT_WAIT_MS = 200;
/** A row hovered this long is read ahead; moving across rows reads none. */
export const HOVER_PREFETCH_MS = 100;

/** The fields of a `GET /api/sessions/[id]` reply a view snapshot keeps. */
export interface SessionViewRead {
  info?: SessionInfo | null;
  snapshotRevision?: string | null;
  treeFormat?: "summary";
  tree: unknown;
  leafId: string | null;
  labels?: Record<string, string>;
  context: {
    messages: AgentMessage[];
    entryIds?: string[];
    oldestEntryId: string | null;
    hasMore: boolean;
    turnsBefore?: number;
    thinkingLevel: string;
    model: { provider: string; modelId: string } | null;
  };
  stats?: unknown;
  totalActiveMs?: number;
}

/**
 * The read the chat makes when it opens a session; `force` also checks the file for appends, `tail` asks for a longer window.
 * With `known`, the revision of the view on screen, the answer is only `unchanged` while the session is still at it.
 */
export function sessionViewReadUrl(sessionId: string, force = false, tail?: number, known?: string): string {
  const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", deferUploads: "1", tree: "summary" });
  if (force) params.set("force", "1");
  if (tail) params.set("tail", String(tail));
  if (known) params.set("known", known);
  return `/api/sessions/${encodeURIComponent(sessionId)}?${params}`;
}

/** The snapshot a read gives, or null for a read the cache cannot validate later. */
export function snapshotOfSessionRead(sessionId: string, read: SessionViewRead): Omit<SessionViewSnapshot, "savedAt"> | null {
  if (read.treeFormat !== "summary" || !read.snapshotRevision) return null;
  const entryIds = read.context.entryIds ?? [];
  return {
    sessionId,
    ...(read.info?.id === sessionId ? { info: read.info } : {}),
    revision: read.snapshotRevision,
    messages: read.context.messages,
    entryIds,
    leafId: read.leafId,
    oldestEntryId: read.context.oldestEntryId,
    hasMore: read.context.hasMore,
    turnsBefore: read.context.turnsBefore ?? 0,
    summaryTree: read.tree,
    ...(read.labels ? { labels: read.labels } : {}),
    thinkingLevel: read.context.thinkingLevel,
    model: read.context.model,
    stats: read.stats,
    totalActiveMs: read.totalActiveMs,
    loadedEntryIds: entryIds,
  };
}

const flights = new Map<string, Promise<void>>();
const revalidations = new Map<string, Promise<void>>();

/** A tab needs a session row too. A read that missed (e.g. a new child's 404)
 * must still reach the panel's retry path even if the list has an older row. */
export function sessionForTab(sessionId: string, sessions: readonly SessionInfo[]): SessionInfo | null {
  const view = peekSessionViewSnapshot(sessionId);
  if (!view && !flights.has(sessionId)) return null;
  return view?.info ?? sessions.find((s) => s.id === sessionId && !s.transient) ?? null;
}

/** Newest user/assistant message time in a snapshot's window, the clock the sidebar's `modified` uses. */
function lastActivityOf(snapshot: SessionViewSnapshot): number | null {
  let latest: number | null = null;
  for (const message of snapshot.messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const time = (message as { timestamp?: unknown }).timestamp;
    if (typeof time === "number" && Number.isFinite(time) && (latest === null || time > latest)) latest = time;
  }
  return latest;
}

/**
 * Whether the session saw activity after its cached window: the sidebar's
 * `modified` is the session's last user/assistant message time (the session
 * list's lastActivityTime), so a newer one means the window misses messages —
 * typically a run that went on after the chat left the session.
 */
export function snapshotMayBeStale(snapshot: SessionViewSnapshot, lastActivityMs: number | undefined): boolean {
  if (typeof lastActivityMs !== "number" || !Number.isFinite(lastActivityMs)) return false;
  const cached = lastActivityOf(snapshot);
  return cached === null || lastActivityMs > cached;
}

/**
 * Re-reads a cached session (with `force`, so appends are seen) and replaces
 * its snapshot when the server's revision moved on. Only the snapshot it
 * started from is replaced: one stored meanwhile is newer than this read.
 */
export function revalidateSessionView(sessionId: string): Promise<void> {
  const inflight = revalidations.get(sessionId);
  if (inflight) return inflight;
  const base = peekSessionViewSnapshot(sessionId);
  const flight = (async () => {
    try {
      const res = await fetch(sessionViewReadUrl(sessionId, true));
      if (!res.ok) return;
      const snapshot = snapshotOfSessionRead(sessionId, await res.json() as SessionViewRead);
      if (!snapshot) return;
      const current = peekSessionViewSnapshot(sessionId);
      if (current !== base) return;
      if (current && current.revision === snapshot.revision) return;
      setSessionViewSnapshot(snapshot);
    } catch {
      // The chat reads the session itself when it opens.
    }
  })();
  revalidations.set(sessionId, flight);
  void flight.finally(() => revalidations.delete(sessionId));
  return flight;
}

/**
 * Reads a session's view into the cache unless it is there; one read per session at a time.
 * `force` is the page's first session: its read went out with the document (lib/early-reads.ts).
 */
export function prefetchSessionView(sessionId: string, force = false): Promise<void> {
  if (peekSessionViewSnapshot(sessionId)) return Promise.resolve();
  const inflight = flights.get(sessionId);
  if (inflight) return inflight;
  const flight = (async () => {
    try {
      const res = await fetchWithEarlyRead(sessionViewReadUrl(sessionId, force));
      if (!res.ok) return;
      const snapshot = snapshotOfSessionRead(sessionId, await res.json() as SessionViewRead);
      // One stored meanwhile (the chat leaving this session) may hold a wider window.
      if (snapshot && !peekSessionViewSnapshot(sessionId)) setSessionViewSnapshot(snapshot);
    } catch {
      // The chat reads the session itself when it opens.
    }
  })();
  flights.set(sessionId, flight);
  void flight.finally(() => flights.delete(sessionId));
  return flight;
}

/** How long a chat waits for a prefetch before it reads the session itself: a dead connection may never answer. */
const FLIGHT_WAIT_MS = 5_000;

/** The prefetch of a session still under way, for a chat that opened before it landed. */
export function sessionViewFlight(sessionId: string): Promise<void> | undefined {
  const flight = flights.get(sessionId);
  return flight && Promise.race([flight, new Promise<void>((resolve) => { setTimeout(resolve, FLIGHT_WAIT_MS); })]);
}

let hoverTimer: ReturnType<typeof setTimeout> | undefined;

/** A row the pointer rests on is read ahead after HOVER_PREFETCH_MS. */
export function prefetchSessionViewOnHover(sessionId: string): void {
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => { void prefetchSessionView(sessionId); }, HOVER_PREFETCH_MS);
}

export function cancelHoverPrefetch(): void {
  clearTimeout(hoverTimer);
}

let navigationEpoch = 0;

/** Any other session pick or new session: a pick still waiting for its view is dropped. */
export function noteSessionNavigation(): void {
  navigationEpoch++;
}

/**
 * Runs `select` once the session's view is cached, or after `maxWaitMs`, unless
 * another pick or navigation came first. A cached view older than
 * `lastActivityMs` (the sidebar's `modified`) is re-read first within the same
 * wait, so the chat paints the newest messages once instead of painting the
 * old window and then the new one.
 */
export function selectWhenSessionViewReady(
  sessionId: string,
  select: () => void,
  maxWaitMs = SELECT_WAIT_MS,
  lastActivityMs?: number,
): void {
  const epoch = ++navigationEpoch;
  whenSessionViewReady(sessionId, () => {
    if (epoch === navigationEpoch) select();
  }, maxWaitMs, lastActivityMs);
}

/** A panel can wait for the same view without cancelling a pending main-chat pick. */
export function whenSessionViewReady(
  sessionId: string,
  open: () => void,
  maxWaitMs = SELECT_WAIT_MS,
  lastActivityMs?: number,
): void {
  const cached = peekSessionViewSnapshot(sessionId);
  if (cached && !snapshotMayBeStale(cached, lastActivityMs)) {
    open();
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, maxWaitMs); });
  const read = cached ? revalidateSessionView(sessionId) : prefetchSessionView(sessionId);
  void Promise.race([read, timeout]).then(() => {
    clearTimeout(timer);
    open();
  });
}

/** Test seam: drop all module state. */
export function resetSessionViewPrefetchForTests(): void {
  flights.clear();
  revalidations.clear();
  clearTimeout(hoverTimer);
  navigationEpoch = 0;
}
