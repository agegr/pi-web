import { useCallback, useEffect, useRef, useState } from "react";
import { applyCatalogAnswer } from "@/components/session-catalog-helpers";
import { keepListedSessions } from "@/lib/listed-sessions";
import { fetchWithEarlyRead, SESSION_SUMMARIES_URL } from "@/lib/early-reads";
import { isSignedOutResponse, loginUrlFor } from "@/lib/login-destination";
import { noteRunningPoll } from "@/lib/page-debug";
import { createServerClock } from "@/lib/unread-markers";
import type { SessionInfo } from "@/lib/types";

// The sidebar's session catalog: the session list (a quick summary first, then the
// details), the sets of sessions that run, wait for input, or wait for a subagent's
// report, and the poll of `/api/agent/running` that keeps them current and reloads
// the list when the server's version moves. The sidebar builds its tree, unread
// markers and completion notices on top of what this hook reports.

export const RUNNING_SESSIONS_POLL_MS = 2500;
const SESSION_DETAILS_HYDRATION_DELAY_MS = 750;
// How long a tab with nothing to open waits for the details before it picks a project without them.
const FIRST_DETAILS_WAIT_MS = 1_000;
// How long the running poll leaves an unknown list version to the first summary (a cold disk).
const INITIAL_SUMMARY_WAIT_MS = 15_000;

function sessionListUrl(summary: boolean, force: boolean, since: string | null): string {
  if (summary) return SESSION_SUMMARIES_URL;
  const params = new URLSearchParams();
  if (force) params.set("force", "1");
  // The server answers only what changed since the list this page holds, when it still has it.
  if (since) params.set("since", since);
  const query = params.toString();
  return query ? `/api/sessions?${query}` : "/api/sessions";
}

/**
 * The running set for a polled id list: `previous` itself while it holds the
 * same ids. A new Set every 2.5 s poll would rebuild every tree row (memoized
 * by identity) and re-run everything that watches the set, for nothing.
 */
export function sameIdsOr(previous: Set<string>, ids: readonly string[]): Set<string> {
  const next = new Set(ids);
  if (next.size !== previous.size) return next;
  for (const id of next) {
    if (!previous.has(id)) return next;
  }
  return previous;
}

export interface SessionCatalogOptions {
  /** Bumped after a change the server already invalidated the list for: the list reloads. */
  refreshKey: number | undefined;
  /** Pins and archive changed in another window, at this revision (useSessionUiState). */
  noteUiRevision: (revision: number | null | undefined) => void;
  /** Each list loaded, when it lands. */
  onSessionsLoaded?: (sessions: SessionInfo[]) => void;
  /** No session is being opened: the first details are asked for as soon as the summary lands. */
  detailsAtOnce?: boolean;
}

export function useSessionCatalog({ refreshKey, noteUiRevision, onSessionsLoaded, detailsAtOnce = false }: SessionCatalogOptions) {
  const onSessionsLoadedRef = useRef(onSessionsLoaded);
  onSessionsLoadedRef.current = onSessionsLoaded;
  const detailsAtOnceRef = useRef(detailsAtOnce);
  detailsAtOnceRef.current = detailsAtOnce;
  const [allSessions, setAllSessions] = useState<SessionInfo[]>([]);
  // Tracked in a ref only: the version is compared against the polled value to
  // decide whether the list needs reloading, and no render reads it.
  const sessionListVersionRef = useRef<number | null>(null);
  // The list as the server last answered it, under its token: `?since=` answers apply to it,
  // not to `allSessions`, which the sidebar may have added rows to.
  const answeredListRef = useRef<{ token: string | null; sessions: SessionInfo[] }>({ token: null, sessions: [] });
  const sessionLoadIdRef = useRef(0);
  // While the first summary list is in flight, the running poll must not take the
  // unknown list version for an invalidation and supersede it with a full scan.
  // Bounded: a summary request that stalls (a dropped phone connection) must not
  // keep the poll from loading the list forever.
  const initialSummaryStartedAtRef = useRef<number | null>(null);
  const [loading, setLoading] = useState(true);
  // The first paint lists summary rows (their time is the file's mtime); the
  // project order is first saved from the full details.
  const [sessionDetailsLoaded, setSessionDetailsLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A slow or stuck details read must not leave a new tab without a composer.
  const [detailsLate, setDetailsLate] = useState(false);
  const detailsSettled = sessionDetailsLoaded || error !== null || detailsLate;
  useEffect(() => {
    if (!detailsAtOnce || loading || detailsSettled) return;
    const timer = setTimeout(() => setDetailsLate(true), FIRST_DETAILS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [detailsAtOnce, loading, detailsSettled]);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const [awaitingInputSessionIds, setAwaitingInputSessionIds] = useState<Set<string>>(() => new Set());
  // Sessions whose subagents can still report back with a run there: not done yet (#1434).
  const [subagentsActiveSessionIds, setSubagentsActiveSessionIds] = useState<Set<string>>(() => new Set());
  // When (this page's clock) the running set was last observed (`latest`),
  // and the observation before it (`before`). A completion shows in the
  // latest answer, so `before` is the last time its session was seen running:
  // its marker is dated then, no later than the run's end, so a read written
  // at that end covers it, and a read written earlier in the run does not.
  const runningObservedAtRef = useRef<{ latest: number | null; before: number | null }>({ latest: null, before: null });
  const serverClockRef = useRef<ReturnType<typeof createServerClock> | null>(null);
  serverClockRef.current ??= createServerClock();
  const currentSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  // Once polling has delivered a snapshot it is the source of truth for
  // running state; late /api/sessions responses must not overwrite it.
  const runningPollAuthoritativeRef = useRef(false);
  const detailsHydrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leftToSignInRef = useRef(false);

  // `alongside` runs in the same render as the new list, when it lands: the
  // running poll's answer, so the two never show one state each.
  const loadSessions = useCallback(async (showLoading = false, force = false, summary = false, alongside?: () => void, signal?: AbortSignal): Promise<boolean> => {
    const loadId = ++sessionLoadIdRef.current;
    const answered = answeredListRef.current;
    try {
      if (showLoading) setLoading(true);
      const res = await fetchWithEarlyRead(sessionListUrl(summary, force, answered.token), {
        cache: "no-store",
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as {
        sessions: SessionInfo[];
        /** Only in an answer to `since`: `sessions` then holds the rows added or changed. */
        removedSessionIds?: string[];
        /** With it: the id each of those rows comes right after, null for the first. */
        afterSessionIds?: (string | null)[];
        listToken?: string;
        sessionListVersion: number;
        runningSessionIds?: string[];
        awaitingInputSessionIds?: string[];
        completionNotificationSuppressedSessionIds?: string[];
      };
      if (loadId !== sessionLoadIdRef.current) return false;
      // Only the latest load lands, so the list it was asked against is still the one held.
      const sessions = applyCatalogAnswer(answered.sessions, data.sessions, data.removedSessionIds && {
        removedIds: data.removedSessionIds,
        afterIds: data.afterSessionIds ?? [],
      });
      answeredListRef.current = { token: data.listToken ?? null, sessions };
      sessionListVersionRef.current = data.sessionListVersion;
      setAllSessions(sessions);
      keepListedSessions(sessions);
      alongside?.();
      // A summary row whose file changed since the last scan is the only one
      // without its details; the others were checked against their file's stat.
      const needsDetails = sessions.some((session) => session.detailsPending === true);
      if (!summary || !needsDetails) setSessionDetailsLoaded(true);
      // Treat the fetched running set as an initial fallback only. Once the
      // lightweight poll is live, a slow session-list fetch cannot overwrite it.
      if (!runningPollAuthoritativeRef.current) {
        currentSuppressedCompletionSessionIdsRef.current = new Set(
          data.completionNotificationSuppressedSessionIds ?? [],
        );
        runningObservedAtRef.current = { latest: Date.now(), before: runningObservedAtRef.current.latest };
        setRunningSessionIds((previous) => sameIdsOr(previous, data.runningSessionIds ?? []));
        setAwaitingInputSessionIds((previous) => sameIdsOr(previous, data.awaitingInputSessionIds ?? []));
      }
      onSessionsLoadedRef.current?.(sessions);
      setError(null);
      return needsDetails;
    } catch (e) {
      if (!signal?.aborted && loadId === sessionLoadIdRef.current) setError(String(e));
      return false;
    } finally {
      if (loadId === sessionLoadIdRef.current) setLoading(false);
    }
  }, []);

  // Nobody keeps the list current once the sidebar is gone.
  useEffect(() => () => keepListedSessions(null), []);

  const initialLoadDone = useRef(false);
  useEffect(() => {
    const isFirst = !initialLoadDone.current;
    initialLoadDone.current = true;
    let active = true;

    if (isFirst) {
      // Header/stat metadata is enough to select the URL session and paint the
      // sidebar. Hydrate exact counts, names, and first messages once the
      // selected chat has had a chance to start loading, and only when the
      // summary has rows a full scan still owes. With no chat to load, the
      // sidebar waits for them to pick a project, so they go at once.
      initialSummaryStartedAtRef.current = Date.now();
      void loadSessions(true, false, true).then((needsDetails) => {
        initialSummaryStartedAtRef.current = null;
        if (!active || !needsDetails) return;
        detailsHydrationTimerRef.current = setTimeout(() => {
          detailsHydrationTimerRef.current = null;
          if (active) void loadSessions(false, true);
        }, detailsAtOnceRef.current ? 0 : SESSION_DETAILS_HYDRATION_DELAY_MS);
      });
    } else {
      // Every refreshKey bump follows a change the server already invalidated
      // the list for (a run's agent_end, a fork, a delete, a name, a new
      // session). Forcing would rescan again and bump the version, so every
      // other open tab would reload the list once more.
      void loadSessions();
    }

    return () => {
      active = false;
      if (detailsHydrationTimerRef.current) {
        clearTimeout(detailsHydrationTimerRef.current);
        detailsHydrationTimerRef.current = null;
      }
    };
  }, [loadSessions, refreshKey]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const schedule = () => {
      clearTimer();
      if (stopped || document.visibilityState !== "visible") return;
      timer = setTimeout(() => void poll(), RUNNING_SESSIONS_POLL_MS);
    };

    const poll = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      const current = new AbortController();
      controller?.abort();
      controller = current;
      // The debug panel's record of this poll (noteRunningPoll() in the finally): the request
      // alone, up to its answer, without the session-list reload that may follow.
      const startedAt = Date.now();
      let answeredAt: number | null = null;
      let outcome: "ok" | "error" | "aborted" = "error";
      let httpStatus: number | null = null;
      try {
        const res = await fetch("/api/agent/running", {
          cache: "no-store",
          signal: current.signal,
        });
        httpStatus = res.status;
        if (!res.ok) {
          // Pi Web says this browser is signed out (the sign-in ran out, a new password, a
          // sign-out in another tab): the login page brings it back here. Once a page, so a
          // person who stays to keep unsaved file edits is not asked again every poll.
          if (!leftToSignInRef.current && await isSignedOutResponse(res) && !stopped) {
            leftToSignInRef.current = true;
            window.location.replace(loginUrlFor(window.location));
          }
          return;
        }
        outcome = "ok";
        const data = await res.json() as {
          sessionListVersion: number;
          runningSessionIds?: string[];
          awaitingInputSessionIds?: string[];
          completionNotificationSuppressedSessionIds?: string[];
          subagentsActiveSessionIds?: string[];
          sessionUiStateRevision?: number | null;
          serverNow?: number;
        };
        answeredAt = Date.now();
        if (stopped || controller !== current) return;
        runningPollAuthoritativeRef.current = true;
        if (typeof data.serverNow === "number") serverClockRef.current?.note(data.serverNow, startedAt, answeredAt);
        // The request's start: the server saw this set no earlier, so a marker dated by it is never late.
        runningObservedAtRef.current = { latest: startedAt, before: runningObservedAtRef.current.latest };
        currentSuppressedCompletionSessionIdsRef.current = new Set(
          data.completionNotificationSuppressedSessionIds ?? [],
        );
        // The answer's running sets, applied with the session list of the same
        // moment: a run's end comes with a new list version (agent_end), and
        // shown before that list, the session would be idle with the times
        // of before its run.
        let applied = false;
        const applyRunning = () => {
          if (applied || stopped || controller !== current) return;
          applied = true;
          setRunningSessionIds((previous) => sameIdsOr(previous, data.runningSessionIds ?? []));
          setAwaitingInputSessionIds((previous) => sameIdsOr(previous, data.awaitingInputSessionIds ?? []));
          setSubagentsActiveSessionIds((previous) => sameIdsOr(previous, data.subagentsActiveSessionIds ?? []));
        };
        // Pins and archive changed in another window: reload them.
        noteUiRevision(data.sessionUiStateRevision);
        // The first summary may still be in flight (a cold disk): its version is
        // unknown, not stale, so a full scan must not supersede it.
        const summaryStartedAt = initialSummaryStartedAtRef.current;
        const summaryInFlight = summaryStartedAt !== null && Date.now() - summaryStartedAt < INITIAL_SUMMARY_WAIT_MS;
        if (!summaryInFlight && data.sessionListVersion !== sessionListVersionRef.current) {
          // Reuse the invalidated cache; forcing a scan would change the version again.
          // A stalled list must not hold up this answer and every poll after it.
          const refresh = new AbortController();
          const deadline = setTimeout(() => refresh.abort(), 15_000);
          await loadSessions(false, false, false, applyRunning, refresh.signal).finally(() => clearTimeout(deadline));
        }
        // No list to wait for, or its load failed or was overtaken.
        applyRunning();
      } catch {
        // Keep the last known state; the next visible-tab poll retries.
        outcome = current.signal.aborted ? "aborted" : "error";
      } finally {
        if (controller === current) controller = null;
        schedule();
        // Assignments only, after the next poll is scheduled: it cannot change how polling goes on.
        noteRunningPoll(startedAt, outcome, httpStatus, answeredAt);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void poll();
        return;
      }
      clearTimer();
      controller?.abort();
      controller = null;
    };

    void poll();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadSessions, noteUiRevision]);

  return {
    allSessions, setAllSessions, loading, sessionDetailsLoaded, detailsSettled, error,
    runningSessionIds, awaitingInputSessionIds, subagentsActiveSessionIds,
    loadSessions,
    /** When the running sets were last observed, on this page's clock (see the sidebar's markers). */
    runningObservedAtRef,
    serverClockRef,
    /** The sessions the last answer said finish without a notice. */
    currentSuppressedCompletionSessionIdsRef,
  };
}
