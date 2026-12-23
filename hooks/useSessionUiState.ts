"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applySessionUiStateRequest,
  emptySessionUiState,
  normalizeSessionUiState,
  snapshotSessionUiFlags,
  type SessionUiFlagsSnapshot,
  type SessionUiState,
  type SessionUiStateRequest,
} from "@/lib/session-ui-state-shared";
import { errorMessage } from "@/lib/errors";

const SESSION_UI_STATE_URL = "/api/sessions/ui-state";

/**
 * Same-origin tabs of this browser hear a landed write at once (only the new
 * revision; each refetches); the visible-tab revision poll stays for other
 * devices, which the channel cannot reach.
 */
const SESSION_UI_STATE_CHANNEL = "pi-web:session-ui-state";

export interface SessionUiStateApi {
  state: SessionUiState;
  /** True after the first GET settled (success or failure). */
  loaded: boolean;
  /**
   * True once server state has been adopted (a GET or a write response); never
   * false again. A failed first GET leaves the local state empty: what is
   * saved on its own (the project order's new keys) waits for this.
   */
  synced: boolean;
  /** Last request error (cleared on the next success). */
  error: string | null;
  /** GET /api/sessions/ui-state; a response older than a later read or write is ignored. */
  refresh(): Promise<void>;
  /** Revision from /api/agent/running: refreshes when it differs and no write is in flight. */
  noteRevision(revision: number | null | undefined): void;
  /** Optimistic: applied locally at once, then POSTed; resolves to whether the server accepted it. */
  apply(request: SessionUiStateRequest): Promise<boolean>;
  /** Flags of `ids` in the current local state, for undo. */
  snapshot(ids: readonly string[]): SessionUiFlagsSnapshot[];
}

interface PendingWrite {
  request: SessionUiStateRequest;
  /** The time the user acted, so a replay keeps the same pinnedAt/archivedAt. */
  now: number;
}

async function responseError(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string") {
      return (data as { error: string }).error;
    }
  } catch {
    // Not JSON: fall back to the status.
  }
  return `HTTP ${response.status}`;
}

async function readState(response: Response): Promise<SessionUiState> {
  if (!response.ok) throw new Error(await responseError(response));
  const data: unknown = await response.json();
  const state = data && typeof data === "object" ? normalizeSessionUiState((data as { state?: unknown }).state) : null;
  if (!state) throw new Error("Invalid session UI state response");
  return state;
}

/**
 * Pin, archive and project order state of the sidebar (`/api/sessions/ui-state`).
 *
 * The local state is always the last server state with every queued write
 * replayed on top, so a GET or a write response that lands while other writes
 * are queued never drops their optimistic effect. Writes run one at a time in
 * call order (archive, then undo, stays ordered on the server).
 *
 * A tab that adopts a server state the revision moved forward tells this
 * browser's other tabs through a BroadcastChannel: a background tab never
 * polls (the running poll is visible-tab only), so without the broadcast its
 * pins, archive and read state stay stale until it is focused. Receivers run
 * the same path as the poll (`noteRevision`), which keeps its pending-write and
 * same-revision guards; the sender does not hear itself, and a receiver that
 * adopts broadcasts in turn only when the revision advanced again, so the tabs
 * converge instead of echoing.
 */
export function useSessionUiState(initialState?: SessionUiState | null): SessionUiStateApi {
  const [state, setState] = useState<SessionUiState>(() => initialState ?? emptySessionUiState());
  const [loaded, setLoaded] = useState(Boolean(initialState));
  const [synced, setSynced] = useState(Boolean(initialState));
  const [error, setError] = useState<string | null>(null);

  const serverStateRef = useRef<SessionUiState>(state);
  const localStateRef = useRef<SessionUiState>(state);
  const pendingRef = useRef<PendingWrite[]>([]);
  const writeChainRef = useRef<Promise<unknown>>(Promise.resolve());
  // Bumped by every GET and every adopted write response: older GETs are stale.
  const loadIdRef = useRef(0);
  const refreshInFlightRef = useRef<number | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);

  /** Adopts a server answer, and tells the browser's other tabs when the revision moved forward. */
  const adoptServerState = useCallback((next: SessionUiState) => {
    const advanced = next.revision > serverStateRef.current.revision;
    serverStateRef.current = next;
    if (advanced) channelRef.current?.postMessage({ revision: next.revision });
  }, []);

  const publish = useCallback(() => {
    let next = serverStateRef.current;
    for (const { request, now } of pendingRef.current) {
      next = applySessionUiStateRequest(next, request, now).state;
    }
    localStateRef.current = next;
    setState(next);
  }, []);

  // keepError: the rollback after a failed write must not hide that failure.
  const load = useCallback(async (keepError: boolean) => {
    const loadId = ++loadIdRef.current;
    refreshInFlightRef.current = loadId;
    try {
      const response = await fetch(SESSION_UI_STATE_URL, { cache: "no-store" });
      const next = await readState(response);
      if (loadId !== loadIdRef.current) return;
      adoptServerState(next);
      publish();
      if (!keepError) setError(null);
      setLoaded(true);
      setSynced(true);
    } catch (err) {
      if (loadId !== loadIdRef.current) return;
      setError(errorMessage(err));
      setLoaded(true);
    } finally {
      if (refreshInFlightRef.current === loadId) refreshInFlightRef.current = null;
    }
  }, [adoptServerState, publish]);

  const refresh = useCallback(() => load(false), [load]);

  const noteRevision = useCallback((revision: number | null | undefined) => {
    if (typeof revision !== "number" || !Number.isFinite(revision)) return;
    if (pendingRef.current.length > 0) return;
    if (revision === serverStateRef.current.revision) return;
    // A current GET is already on its way; a stale one does not count.
    if (refreshInFlightRef.current !== null && refreshInFlightRef.current === loadIdRef.current) return;
    void refresh();
  }, [refresh]);

  const apply = useCallback((request: SessionUiStateRequest): Promise<boolean> => {
    const pending: PendingWrite = { request, now: Date.now() };
    pendingRef.current = [...pendingRef.current, pending];
    publish();

    const run = async (): Promise<boolean> => {
      let ok = false;
      try {
        const response = await fetch(SESSION_UI_STATE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          cache: "no-store",
        });
        const next = await readState(response);
        // Any GET started before this response may predate the write.
        loadIdRef.current++;
        adoptServerState(next);
        setError(null);
        setLoaded(true);
        setSynced(true);
        ok = true;
      } catch (err) {
        setError(errorMessage(err));
      }
      pendingRef.current = pendingRef.current.filter((item) => item !== pending);
      publish();
      // Roll back to what the server really holds (the request may or may not have landed).
      if (!ok) await load(true);
      return ok;
    };

    const result = writeChainRef.current.then(run, run);
    writeChainRef.current = result;
    return result;
  }, [adoptServerState, load, publish]);

  const snapshot = useCallback(
    (ids: readonly string[]) => snapshotSessionUiFlags(localStateRef.current, ids),
    [],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Another tab of this browser adopted a newer state (its own write, or a
  // poll that picked up another device's): refetch through the poll's path.
  // BroadcastChannel reaches background tabs, which the poll never does.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(SESSION_UI_STATE_CHANNEL);
    channelRef.current = channel;
    channel.onmessage = (event) => {
      const revision = (event.data as { revision?: unknown } | null)?.revision;
      if (typeof revision === "number") noteRevision(revision);
    };
    return () => {
      channel.close();
      channelRef.current = null;
    };
  }, [noteRevision]);

  return useMemo(
    () => ({ state, loaded, synced, error, refresh, noteRevision, apply, snapshot }),
    [state, loaded, synced, error, refresh, noteRevision, apply, snapshot],
  );
}
