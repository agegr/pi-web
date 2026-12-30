import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { AgentWireEvent } from "@/lib/agent-events";
import {
  AgentEventConnection,
  canReleaseHiddenEventStream,
  SESSION_LEASE_TIMEOUT_MS,
  sessionLeaseShowsActivity,
  type SessionLeaseReply,
} from "@/lib/agent-event-connection";
import { AGENT_EVENT_HEARTBEAT_MS } from "@/lib/agent-event-wire";
import type { DebugClientLease, DebugClientSession, DebugEventConnectionSnapshot, DebugStreamCloseReason } from "@/lib/debug-types";
import { pageId, peekPageId, trackEventSource } from "@/lib/page-debug";
import { openEventStream } from "@/lib/shared-event-source";
import { HIDDEN_PAGE_GRACE_MS } from "@/hooks/usePageHidden";

// A session's event stream in the page, and the lease that keeps the session
// alive: when the stream opens and closes (the selected session's always, a
// session left mid-run until its grace ends, a hidden page's idle one let go
// of), the lease renewals, and the debug panel's view of both. The session hook
// handles the events and reads what a reopened stream missed.

const EVENT_STREAM_IDLE_GRACE_MS = 30_000;
// How often a grace that found a compaction under way checks again.
const EVENT_STREAM_GRACE_POLL_MS = 600;
const EVENT_STREAM_READY_TIMEOUT_MS = 60_000;
const EVENT_STREAM_RECONNECT_DELAY_MS = 1_000;
const RECONNECT_NOTICE_DELAY_MS = 3_000;
const SESSION_LEASE_RENEW_INTERVAL_MS = 30_000;
// A ready stream silent for two and a half heartbeats is dead (AgentEventConnection reconnects).
const EVENT_STREAM_STALE_MS = AGENT_EVENT_HEARTBEAT_MS * 2.5;
type SessionLeaseOutcome = SessionLeaseReply | "unanswered" | null;

function sessionLeaseUrl(sid: string): string {
  return `/api/agent/${encodeURIComponent(sid)}/lease`;
}

/**
 * What the end of a left session's grace found on the server: a run under way
 * keeps the stream, a compaction checks again, nothing under way closes it.
 */
export type EventStreamGraceCheck = "keep" | "poll" | "close";

export interface UseSessionEventStreamOptions {
  /** The session the page has selected (`session?.id`). */
  selectedSessionId: string | null | undefined;
  /** Nothing under way in the page: no run, `!` command, compaction or open extension UI. */
  idle: boolean;
  /** The session the page acts on: the selected one, or a fresh composer's. */
  sessionIdRef: RefObject<string | null>;
  /** The selected session, as a ref. */
  sessionPropIdRef: RefObject<string | null>;
  /** A session the server ended: nothing reconnects to it. */
  endedSessionRef: RefObject<string | null>;
  sessionHookMountedRef: RefObject<boolean>;
  agentRunningRef: RefObject<boolean>;
  bashRunningRef: RefObject<boolean>;
  isCompactingRef: RefObject<boolean>;
  extensionUiCountRef: RefObject<number>;
  onEvent: (event: AgentWireEvent) => void;
  /**
   * Reads the server's state at the end of a left session's grace and shows a
   * run it finds. `isCurrent()` turns false once the grace is cancelled: show
   * nothing then. A throw checks again later.
   */
  checkGraceEnd: (sid: string, isCurrent: () => boolean) => Promise<EventStreamGraceCheck>;
  /** A released stream opened again, a dropped one reconnected, or a read got no answer: read what was missed. */
  onReattached: (sid: string) => void;
  /** Registers the debug panel's reader of this page's stream and lease. */
  onDebugSnapshotReaderChange?: (reader: (() => DebugClientSession) | null) => void;
}

export function useSessionEventStream(options: UseSessionEventStreamOptions) {
  const {
    selectedSessionId, idle,
    sessionIdRef, sessionPropIdRef, endedSessionRef, sessionHookMountedRef,
    agentRunningRef, bashRunningRef, isCompactingRef, extensionUiCountRef,
    onDebugSnapshotReaderChange,
  } = options;
  // The latest callbacks, read when they are called: the connection and timers outlive a render.
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  const eventConnectionRef = useRef<AgentEventConnection | null>(null);
  // Distinct outages on the same session must not inherit a visible notice.
  const [outage, setOutage] = useState<{ sessionId: string } | null>(null);
  const [notice, setNotice] = useState<typeof outage>(null);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const graceGenerationRef = useRef(0);
  const graceActiveRef = useRef(false);
  const graceDueAtRef = useRef<number | null>(null);
  // True while a hidden page has let go of the selected session's idle stream
  // (HTTP/1.1 allows a browser six connections per origin, shared by its tabs).
  const releasedRef = useRef(false);
  // Moves on each time a released stream is opened again, so the release
  // effect arms its grace anew for a page still hidden.
  const [reattachCount, setReattachCount] = useState(0);
  // The lease request in flight: the renewal tick and the release check share it.
  const leaseRequestRef = useRef<{ sid: string; promise: Promise<SessionLeaseOutcome> } | null>(null);
  // What the debug panel reads (readDebugSnapshot below): written beside the
  // timers and requests they describe, read by nothing that decides anything.
  const leaseDebugRef = useRef<Pick<DebugClientLease, "renewStartedAt" | "inFlightSince" | "requests" | "unanswered" | "errors" | "last">>({
    renewStartedAt: null, inFlightSince: null, requests: 0, unanswered: 0, errors: 0, last: null,
  });
  const releaseDebugRef = useRef<{ count: number; lastAt: number | null }>({ count: 0, lastAt: null });
  const reattachDebugRef = useRef<DebugClientSession["reattached"]>({ count: 0, lastAt: null, lastReason: null });
  const hiddenReleaseDueAtRef = useRef<number | null>(null);

  // Whether the page wants the stream of `sid` open: the connection asks it
  // before each (re)connect, the debug reader to show it.
  const wantsEventStream = useCallback((sid: string) => (
    sessionHookMountedRef.current
    && endedSessionRef.current !== sid
    && sessionIdRef.current === sid
    && (
      agentRunningRef.current
      || graceActiveRef.current
      || (sessionPropIdRef.current === sid && !releasedRef.current)
    )
  ), [agentRunningRef, endedSessionRef, sessionHookMountedRef, sessionIdRef, sessionPropIdRef]);

  if (!eventConnectionRef.current) {
    eventConnectionRef.current = new AgentEventConnection({
      createSource: (sid) => trackEventSource(
        "agent",
        openEventStream(`/api/agent/${encodeURIComponent(sid)}/events?holder=${encodeURIComponent(pageId())}&outputDeltas=1&deferImages=1`),
        sid,
      ),
      // The wire boundary: the stream's JSON is the server's `AgentWireEvent`.
      onEvent: (event) => callbacksRef.current.onEvent(event),
      // A dropped stream lost every event sent until it reconnected: a tool's
      // result, whole assistant messages, a run that settled. Read them as a
      // released stream that opens again does.
      onResumed: (sid) => {
        if (sessionHookMountedRef.current && sessionIdRef.current === sid) callbacksRef.current.onReattached(sid);
      },
      shouldMaintain: wantsEventStream,
      onRetryingChange: (sid) => setOutage(sid === null ? null : { sessionId: sid }),
      readinessTimeoutMs: EVENT_STREAM_READY_TIMEOUT_MS,
      reconnectDelayMs: EVENT_STREAM_RECONNECT_DELAY_MS,
      staleAfterMs: EVENT_STREAM_STALE_MS,
      onUnexpectedError: (error) => {
        console.error("Failed to maintain the agent event stream:", error);
      },
    });
  }

  // The stream may be shared by several tabs. Each tab waits for three
  // uninterrupted seconds in the foreground before it shows a warning.
  const retrying = outage?.sessionId === selectedSessionId ? outage : null;
  useEffect(() => {
    if (!retrying) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restart = () => {
      clearTimeout(timer);
      setNotice(null);
      if (document.visibilityState !== "hidden") {
        timer = setTimeout(() => setNotice(retrying), RECONNECT_NOTICE_DELAY_MS);
      }
    };
    restart();
    document.addEventListener("visibilitychange", restart);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", restart);
    };
  }, [retrying]);

  const cancelEventStreamGrace = useCallback(() => {
    graceGenerationRef.current += 1;
    graceActiveRef.current = false;
    graceDueAtRef.current = null;
    if (graceTimerRef.current) {
      clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
  }, []);

  // `reason` only labels the close for the debug panel.
  const closeEvents = useCallback((reason?: DebugStreamCloseReason) => {
    eventConnectionRef.current?.close(reason);
  }, []);

  const ensureEventsConnected = useCallback((sid: string) => (
    eventConnectionRef.current!.ensureConnected(sid)
  ), []);

  const maintainEventsConnected = useCallback((sid: string) => {
    eventConnectionRef.current!.maintain(sid);
  }, []);

  // A read of the session got no answer: read again (`onReattached`) once the stream has the server.
  const readAgain = useCallback((sid: string) => {
    eventConnectionRef.current!.readAgain(sid);
  }, []);

  // Keep the selected session's stream open even while its agent is idle. The
  // session itself stays alive on the page's lease renewals (below), which stop
  // if the browser disappears.
  useEffect(() => {
    const sid = selectedSessionId;
    if (!sid) return;
    // React Strict Mode re-runs every effect after a simulated unmount, in
    // declaration order. The session hook's mount-only effect flips this ref to
    // false in its cleanup and only restores it when it re-runs *after* this one,
    // so without re-asserting it here shouldMaintain() refuses the connection
    // and the selected session never opens its event stream.
    sessionHookMountedRef.current = true;
    releasedRef.current = false;
    maintainEventsConnected(sid);
    return () => {
      // Read at cleanup, not at mount: once the one connection serves another
      // session, closing it would cut that session's stream.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      if (sessionIdRef.current === sid) eventConnectionRef.current?.close("deselected");
    };
  }, [maintainEventsConnected, selectedSessionId, sessionHookMountedRef, sessionIdRef]);

  // A session left mid-run (the page moved to a fresh composer) keeps its stream
  // for EVENT_STREAM_IDLE_GRACE_MS after the run, for extension follow-ups; then
  // the server's state decides (checkGraceEnd). The selected session keeps its own.
  const scheduleEventStreamClose = useCallback((sid: string) => {
    cancelEventStreamGrace();
    if (sessionPropIdRef.current === sid) return;
    graceActiveRef.current = true;
    const generation = graceGenerationRef.current;
    const isCurrent = () => (
      generation === graceGenerationRef.current
      && sessionIdRef.current === sid
      && graceActiveRef.current
    );
    const checkAfter = (ms: number) => {
      graceTimerRef.current = setTimeout(() => void check(), ms);
      graceDueAtRef.current = Date.now() + ms;
    };
    const check = async () => {
      if (!isCurrent()) return;
      let outcome: EventStreamGraceCheck;
      try {
        outcome = await callbacksRef.current.checkGraceEnd(sid, isCurrent);
      } catch {
        // Keep the stream alive while state cannot be verified.
        outcome = "poll";
      }
      if (!isCurrent()) return;
      if (outcome === "poll") {
        checkAfter(EVENT_STREAM_GRACE_POLL_MS);
        return;
      }
      graceActiveRef.current = false;
      graceTimerRef.current = null;
      graceDueAtRef.current = null;
      if (outcome === "close") closeEvents("grace_end");
    };
    checkAfter(EVENT_STREAM_IDLE_GRACE_MS);
  }, [cancelEventStreamGrace, closeEvents, sessionIdRef, sessionPropIdRef]);

  // An extension's session_start may wait on a dialog, which only the event stream shows (#1678),
  // and get_commands waits for session_start. A fresh composer has no stream (a prompt and a `!`
  // command open one themselves), so it holds one while the request is out, and lets go of it
  // after, as before, unless something in the page still needs it. A selected session keeps its own.
  const withSessionStartStream = useCallback(async <T,>(sid: string, request: () => Promise<T>): Promise<T> => {
    const fresh = sessionPropIdRef.current === null && sessionHookMountedRef.current;
    if (fresh) void eventConnectionRef.current?.ensureConnected(sid).catch(() => {});
    try {
      return await request();
    } finally {
      if (
        fresh
        && sessionPropIdRef.current === null
        && sessionIdRef.current === sid
        && extensionUiCountRef.current === 0
        && !agentRunningRef.current
        && !bashRunningRef.current
      ) {
        eventConnectionRef.current?.close("grace_end");
      }
    }
  }, [agentRunningRef, bashRunningRef, extensionUiCountRef, sessionHookMountedRef, sessionIdRef, sessionPropIdRef]);

  // One lease request: it resets the session's idle countdown (renewIdleTimer())
  // and reports what is under way there (SessionLeaseReply). A reply that does
  // not come within SESSION_LEASE_TIMEOUT_MS, or no network, is "unanswered";
  // an error reply is null.
  const requestLease = useCallback((sid: string): Promise<SessionLeaseOutcome> => {
    const pending = leaseRequestRef.current;
    if (pending?.sid === sid) return pending.promise;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SESSION_LEASE_TIMEOUT_MS);
    const request: { sid: string; promise: Promise<SessionLeaseOutcome> } = { sid, promise: Promise.resolve(null) };
    request.promise = (async (): Promise<SessionLeaseOutcome> => {
      let httpStatus: number | null = null;
      let result: SessionLeaseOutcome = null;
      const startedAt = Date.now();
      leaseDebugRef.current.inFlightSince = startedAt;
      leaseDebugRef.current.requests += 1;
      try {
        const response = await fetch(sessionLeaseUrl(sid), { method: "POST", cache: "no-store", signal: controller.signal });
        httpStatus = response.status;
        result = response.ok ? await response.json() as SessionLeaseReply : null;
        return result;
      } catch (error) {
        // Timed out (queued behind open streams) or no network. A body that is no
        // JSON counts as an error reply.
        result = controller.signal.aborted || error instanceof TypeError ? "unanswered" : null;
        return result;
      } finally {
        clearTimeout(timeout);
        if (leaseRequestRef.current === request) leaseRequestRef.current = null;
        // The debug panel's record of it; whatever the reply holds, it cannot throw from here.
        try {
          const lease = leaseDebugRef.current;
          const at = Date.now();
          const outcome = result === "unanswered" ? "unanswered" : result === null ? "error" : "reply";
          if (outcome === "unanswered") lease.unanswered += 1;
          if (outcome === "error") lease.errors += 1;
          const reply = typeof result === "object" && result !== null ? result : null;
          lease.inFlightSince = null;
          lease.last = {
            at,
            durationMs: Math.max(0, at - startedAt),
            outcome,
            httpStatus,
            reply: reply && {
              running: reply.running === true,
              awaitingInput: reply.awaitingInput === true,
              subagentsActive: reply.subagentsActive === true,
            },
          };
        } catch {}
      }
    })();
    leaseRequestRef.current = request;
    return request.promise;
  }, []);

  // A page hidden for HIDDEN_PAGE_GRACE_MS lets go of the selected session's
  // stream while nothing needs it (#1283): each one holds a browser connection,
  // and over HTTP/1.1 a few background tabs exhaust the six per origin, so every
  // other request (Settings, message sync) queues in the browser until a tab
  // closes. A run, a `!` command, a compaction or an open extension dialog in the
  // page keeps it without asking (`idle`). Otherwise the grace ends with a lease
  // request, and the stream closes only if its reply shows nothing under way
  // (canReleaseHiddenEventStream(): a run another tab started, an extension
  // dialog, a subagent whose end starts a turn here); the check repeats each
  // grace while hidden. A run that settles while hidden starts the grace again,
  // which also covers extension follow-ups right after prompt_done.
  useEffect(() => {
    const sid = selectedSessionId;
    if (!sid || !idle) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const releasable = () => (
      !disposed
      && document.visibilityState === "hidden"
      && !releasedRef.current
      && sessionIdRef.current === sid
      && sessionPropIdRef.current === sid
      && !agentRunningRef.current
      && !bashRunningRef.current
    );
    const check = async () => {
      timer = null;
      hiddenReleaseDueAtRef.current = null;
      if (!releasable()) return;
      const reply = await requestLease(sid);
      if (!releasable()) return;
      if (!canReleaseHiddenEventStream(reply)) {
        arm();
        return;
      }
      releasedRef.current = true;
      releaseDebugRef.current = { count: releaseDebugRef.current.count + 1, lastAt: Date.now() };
      closeEvents("released");
    };
    const arm = () => {
      if (timer !== null) return;
      timer = setTimeout(() => void check(), HIDDEN_PAGE_GRACE_MS);
      hiddenReleaseDueAtRef.current = Date.now() + HIDDEN_PAGE_GRACE_MS;
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        arm();
      } else if (timer) {
        clearTimeout(timer);
        timer = null;
        hiddenReleaseDueAtRef.current = null;
      }
    };
    if (document.visibilityState === "hidden") arm();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      hiddenReleaseDueAtRef.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [agentRunningRef, bashRunningRef, closeEvents, idle, reattachCount, requestLease, selectedSessionId, sessionIdRef, sessionPropIdRef]);

  // Open a released stream again; the session hook reads what it missed (a run
  // another tab, a device or an extension started or finished, statuses).
  // `connected` resumes a streaming run and replays pending extension dialogs,
  // so their completion and attention notifications reach the page as if it had
  // never let go. Nothing is resent.
  const reattachEventStream = useCallback((sid: string, reason: "visible" | "activity") => {
    if (!releasedRef.current || endedSessionRef.current === sid) return;
    releasedRef.current = false;
    reattachDebugRef.current = { count: reattachDebugRef.current.count + 1, lastAt: Date.now(), lastReason: reason };
    setReattachCount((count) => count + 1);
    if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || sessionPropIdRef.current !== sid) return;
    maintainEventsConnected(sid);
    callbacksRef.current.onReattached(sid);
  }, [endedSessionRef, maintainEventsConnected, sessionHookMountedRef, sessionIdRef, sessionPropIdRef]);

  // The page keeps its selected session alive with a lease renewal every
  // SESSION_LEASE_RENEW_INTERVAL_MS, each one resetting the session's idle
  // countdown, whether or not it holds the event stream: a hidden page lets go
  // of the stream (#1283), not of the session, so the idle wrapper and an
  // extension's timer in it live on. A released page
  // reads each reply and opens the stream again as soon as something is under
  // way (sessionLeaseShowsActivity()); one that comes back opens it at once. A
  // dead stream is the connection's heartbeat watchdog's to notice.
  useEffect(() => {
    const sid = selectedSessionId;
    if (!sid) return;
    let disposed = false;
    const leaseDebug = leaseDebugRef.current;
    const renew = async () => {
      const reply = await requestLease(sid);
      if (disposed || document.visibilityState !== "hidden") return;
      if (sessionLeaseShowsActivity(reply)) reattachEventStream(sid, "activity");
    };
    void renew();
    const interval = setInterval(() => void renew(), SESSION_LEASE_RENEW_INTERVAL_MS);
    leaseDebug.renewStartedAt = Date.now();
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      reattachEventStream(sid, "visible");
      // A frozen background page renewed nothing; coming back renews at once.
      void renew();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      clearInterval(interval);
      leaseDebug.renewStartedAt = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [reattachEventStream, requestLease, selectedSessionId]);

  // The debug panel's view of this page's stream and lease, read on its own
  // clock. Refs and plain copies only: it requests, opens, arms and renders nothing.
  const readDebugSnapshot = useCallback((): DebugClientSession => {
    let connection: DebugEventConnectionSnapshot | null = null;
    try {
      // A connection built before a hot reload may lack snapshot().
      connection = eventConnectionRef.current?.snapshot?.() ?? null;
    } catch {
      connection = null;
    }
    const sid = sessionIdRef.current;
    const lease = leaseDebugRef.current;
    const reattached = reattachDebugRef.current;
    return {
      pageId: peekPageId(),
      sessionId: sid,
      selectedSessionId: sessionPropIdRef.current,
      mounted: sessionHookMountedRef.current,
      wantsStream: sid !== null && wantsEventStream(sid),
      connection,
      released: { active: releasedRef.current, ...releaseDebugRef.current },
      reattached: { ...reattached },
      hiddenReleaseDueAt: hiddenReleaseDueAtRef.current,
      hiddenGraceMs: HIDDEN_PAGE_GRACE_MS,
      graceDueAt: graceDueAtRef.current,
      run: {
        agentRunning: agentRunningRef.current,
        bashRunning: bashRunningRef.current,
        compacting: isCompactingRef.current,
        dialogs: extensionUiCountRef.current,
      },
      lease: {
        renewIntervalMs: SESSION_LEASE_RENEW_INTERVAL_MS,
        renewStartedAt: lease.renewStartedAt,
        inFlightSince: lease.inFlightSince,
        requests: lease.requests,
        unanswered: lease.unanswered,
        errors: lease.errors,
        last: lease.last && { ...lease.last, reply: lease.last.reply && { ...lease.last.reply } },
      },
    };
  }, [agentRunningRef, bashRunningRef, extensionUiCountRef, isCompactingRef, sessionHookMountedRef, sessionIdRef, sessionPropIdRef, wantsEventStream]);

  useEffect(() => {
    onDebugSnapshotReaderChange?.(readDebugSnapshot);
    return () => onDebugSnapshotReaderChange?.(null);
  }, [readDebugSnapshot, onDebugSnapshotReaderChange]);

  return {
    ensureEventsConnected,
    showReconnectNotice: retrying !== null && notice === retrying,
    maintainEventsConnected,
    closeEvents,
    cancelEventStreamGrace,
    scheduleEventStreamClose,
    withSessionStartStream,
    readAgain,
  };
}
