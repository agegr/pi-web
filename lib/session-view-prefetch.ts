// A session picked in the sidebar opens from the view cache (lib/session-view-cache.ts):
// its first history window is read before the chat switches to it, so the chat
// mounts with its messages instead of a "Loading session..." frame. The old
// session stays on screen while the read runs, at most SELECT_WAIT_MS.

import { peekSessionViewSnapshot, setSessionViewSnapshot, type SessionViewSnapshot } from "./session-view-cache";
import type { AgentMessage } from "./types";

/** Longest a pick keeps the old session on screen while its view is read. */
export const SELECT_WAIT_MS = 200;
/** A row hovered this long is read ahead; moving across rows reads none. */
export const HOVER_PREFETCH_MS = 100;

/** The fields of a `GET /api/sessions/[id]` reply a view snapshot keeps. */
export interface SessionViewRead {
  snapshotRevision?: string | null;
  treeFormat?: "summary";
  tree: unknown;
  leafId: string | null;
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

/** The read the chat makes when it opens a session; `force` also checks the file for appends. */
export function sessionViewReadUrl(sessionId: string, force = false): string {
  const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", tree: "summary" });
  if (force) params.set("force", "1");
  return `/api/sessions/${encodeURIComponent(sessionId)}?${params}`;
}

/** The snapshot a read gives, or null for a read the cache cannot validate later. */
export function snapshotOfSessionRead(sessionId: string, read: SessionViewRead): Omit<SessionViewSnapshot, "savedAt"> | null {
  if (read.treeFormat !== "summary" || !read.snapshotRevision) return null;
  const entryIds = read.context.entryIds ?? [];
  return {
    sessionId,
    revision: read.snapshotRevision,
    messages: read.context.messages,
    entryIds,
    leafId: read.leafId,
    oldestEntryId: read.context.oldestEntryId,
    hasMore: read.context.hasMore,
    turnsBefore: read.context.turnsBefore ?? 0,
    summaryTree: read.tree,
    thinkingLevel: read.context.thinkingLevel,
    model: read.context.model,
    stats: read.stats,
    totalActiveMs: read.totalActiveMs,
    loadedEntryIds: entryIds,
  };
}

const flights = new Map<string, Promise<void>>();

/** Reads a session's view into the cache unless it is there; one read per session at a time. */
export function prefetchSessionView(sessionId: string): Promise<void> {
  if (peekSessionViewSnapshot(sessionId)) return Promise.resolve();
  const inflight = flights.get(sessionId);
  if (inflight) return inflight;
  const flight = (async () => {
    try {
      const res = await fetch(sessionViewReadUrl(sessionId));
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
 * another pick or navigation came first.
 */
export function selectWhenSessionViewReady(sessionId: string, select: () => void, maxWaitMs = SELECT_WAIT_MS): void {
  const epoch = ++navigationEpoch;
  if (peekSessionViewSnapshot(sessionId)) {
    select();
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, maxWaitMs); });
  void Promise.race([prefetchSessionView(sessionId), timeout]).then(() => {
    clearTimeout(timer);
    if (epoch === navigationEpoch) select();
  });
}

/** Test seam: drop all module state. */
export function resetSessionViewPrefetchForTests(): void {
  flights.clear();
  clearTimeout(hoverTimer);
  navigationEpoch = 0;
}
