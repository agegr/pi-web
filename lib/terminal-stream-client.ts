import { pageId, trackEventSource } from "./page-debug";
import type { TerminalEvent } from "./terminal-manager";
import type { MultiplexTerminalEvent } from "./terminal-stream-hub";

export interface TerminalStreamSubscriber {
  getAfter: () => number | undefined;
  onAttached: () => void;
  onEvent: (event: TerminalEvent) => void;
  onError: (closed: boolean, message?: string) => void;
  onDisconnect: () => void;
}

export interface EventSourceLike {
  readonly readyState: number;
  onmessage: ((event: MessageEvent<string>) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
  addEventListener?(type: "open" | "error", listener: () => void): void;
}

interface EventTargetLike {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface TerminalStreamClientOptions {
  createEventSource?: (url: string) => EventSourceLike;
  fetchImpl?: typeof fetch;
  getPageId?: () => string;
  isOnline?: () => boolean;
  windowTarget?: EventTargetLike | null;
}

interface SubscriberEntry {
  subscriber: TerminalStreamSubscriber;
  attachedStream: string | null;
  attachingStream: string | null;
}

const EVENT_SOURCE_CLOSED = 2;

/**
 * Shares one EventSource (`/api/terminal/events`) across every open terminal tab in
 * the page so opening many terminals never exhausts HTTP/1.1's six-connection pool.
 */
export function createTerminalStreamClient(options: TerminalStreamClientOptions = {}) {
  const createSource: (url: string) => EventSourceLike = options.createEventSource
    ?? ((url: string) => trackEventSource("terminal", new EventSource(url), "terminals"));
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const getHolder = options.getPageId ?? pageId;
  const isOnline = options.isOnline ?? (() => typeof navigator === "undefined" || navigator.onLine);
  const windowTarget = options.windowTarget !== undefined
    ? options.windowTarget
    : (typeof window !== "undefined" ? window : null);

  const entries = new Map<string, SubscriberEntry>();
  const pendingUnsubscribes = new Set<string>();
  let source: EventSourceLike | null = null;
  let streamId: string | null = null;
  let flushScheduled = false;
  let listenersAttached = false;

  const markDetached = () => {
    streamId = null;
    pendingUnsubscribes.clear();
    for (const entry of entries.values()) {
      entry.attachedStream = null;
      entry.attachingStream = null;
    }
  };

  const closeSource = () => {
    const active = source;
    source = null;
    markDetached();
    if (active) {
      active.onmessage = null;
      active.onerror = null;
      active.close();
    }
  };

  const attachWindowListeners = () => {
    if (listenersAttached || !windowTarget) return;
    listenersAttached = true;
    windowTarget.addEventListener("pagehide", handleDisconnect);
    windowTarget.addEventListener("pageshow", handlePageShow);
    windowTarget.addEventListener("offline", handleDisconnect);
    windowTarget.addEventListener("online", handleOnline);
  };

  const detachWindowListeners = () => {
    if (!listenersAttached || !windowTarget) return;
    listenersAttached = false;
    windowTarget.removeEventListener("pagehide", handleDisconnect);
    windowTarget.removeEventListener("pageshow", handlePageShow);
    windowTarget.removeEventListener("offline", handleDisconnect);
    windowTarget.removeEventListener("online", handleOnline);
  };

  const notifyAttached = (entry: SubscriberEntry, currentStream: string) => {
    if (entry.attachedStream === currentStream) return;
    entry.attachedStream = currentStream;
    entry.attachingStream = null;
    entry.subscriber.onAttached();
  };

  const flushMutations = () => {
    if (!streamId || entries.size === 0) {
      if (entries.size === 0) closeSource();
      return;
    }
    const targetStream = streamId;
    const toSubscribe: Array<{ id: string; after?: number }> = [];
    for (const [id, entry] of entries) {
      if (entry.attachedStream === targetStream || entry.attachingStream === targetStream) continue;
      entry.attachingStream = targetStream;
      const after = entry.subscriber.getAfter();
      toSubscribe.push(after === undefined ? { id } : { id, after });
    }
    const toUnsubscribe = [...pendingUnsubscribes];
    pendingUnsubscribes.clear();
    if (toSubscribe.length === 0 && toUnsubscribe.length === 0) return;

    void (async () => {
      try {
        const response = await fetchImpl("/api/terminal/events", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stream: targetStream,
            ...(toSubscribe.length ? { subscribe: toSubscribe } : {}),
            ...(toUnsubscribe.length ? { unsubscribe: toUnsubscribe } : {}),
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (streamId !== targetStream) return;
        if (response.status === 404) {
          // The stream ended on the server before our subscribe landed; reopen cleanly.
          closeSource();
          for (const entry of [...entries.values()]) entry.subscriber.onDisconnect();
          ensureOpen();
          return;
        }
        const data = await response.json().catch(() => null) as { error?: string; subscribed?: string[]; missing?: string[] } | null;
        if (streamId !== targetStream) return;
        if (!response.ok) {
          const message = data?.error ?? `HTTP ${response.status}`;
          for (const item of toSubscribe) {
            const entry = entries.get(item.id);
            if (!entry || entry.attachingStream !== targetStream) continue;
            entry.attachingStream = null;
            entry.subscriber.onError(true, message);
          }
          return;
        }
        for (const id of data?.subscribed ?? []) {
          const entry = entries.get(id);
          if (entry) notifyAttached(entry, targetStream);
        }
        for (const id of data?.missing ?? []) {
          const entry = entries.get(id);
          if (!entry) continue;
          entries.delete(id);
          entry.subscriber.onError(true, "Terminal expired or closed");
        }
        if (entries.size === 0) {
          closeSource();
          detachWindowListeners();
        }
      } catch (error) {
        if (streamId !== targetStream) return;
        const message = error instanceof Error ? error.message : String(error);
        const closed = !source || source.readyState === EVENT_SOURCE_CLOSED;
        for (const item of toSubscribe) {
          const entry = entries.get(item.id);
          if (!entry || entry.attachingStream !== targetStream) continue;
          entry.attachingStream = null;
          entry.subscriber.onError(closed, closed ? message : undefined);
        }
      }
    })();
  };

  const scheduleFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      flushMutations();
    });
  };

  const ensureOpen = () => {
    if (entries.size === 0 || !isOnline()) return;
    if (source) {
      if (streamId) scheduleFlush();
      return;
    }
    const query = new URLSearchParams({ holder: getHolder() });
    const next = createSource(`/api/terminal/events?${query}`);
    source = next;
    streamId = null;

    next.onmessage = (message) => {
      if (source !== next) return;
      let event: MultiplexTerminalEvent;
      try {
        event = JSON.parse(message.data) as MultiplexTerminalEvent;
      } catch {
        return;
      }
      if (event.type === "ready") {
        streamId = event.stream;
        pendingUnsubscribes.clear();
        for (const entry of entries.values()) {
          entry.attachedStream = null;
          entry.attachingStream = null;
        }
        scheduleFlush();
        return;
      }
      const entry = entries.get(event.id);
      if (!entry) return;
      if (event.type === "missing") {
        entries.delete(event.id);
        entry.subscriber.onError(true, "Terminal expired or closed");
        if (entries.size === 0) {
          closeSource();
          detachWindowListeners();
        }
        return;
      }
      if (event.type === "output") {
        if (streamId) notifyAttached(entry, streamId);
        entry.subscriber.onEvent({
          type: "output",
          data: event.data,
          offset: event.offset,
          ...(event.reset !== undefined ? { reset: event.reset } : {}),
        });
        return;
      }
      // Server already detached this terminal upon exit/closed.
      entry.attachedStream = null;
      entry.attachingStream = null;
      entry.subscriber.onEvent(
        event.type === "exit"
          ? { type: "exit", exitCode: event.exitCode }
          : { type: "closed" },
      );
    };

    next.onerror = () => {
      if (source !== next) return;
      const closed = next.readyState === EVENT_SOURCE_CLOSED;
      markDetached();
      if (closed) {
        next.onmessage = null;
        next.onerror = null;
        source = null;
      }
      for (const entry of [...entries.values()]) {
        entry.subscriber.onError(closed);
      }
    };
  };

  function handleDisconnect() {
    closeSource();
    for (const entry of [...entries.values()]) entry.subscriber.onDisconnect();
  }

  function handlePageShow(event: Event) {
    if ((event as PageTransitionEvent).persisted) ensureOpen();
  }

  function handleOnline() {
    ensureOpen();
  }

  return {
    subscribe(id: string, subscriber: TerminalStreamSubscriber): () => void {
      const entry: SubscriberEntry = { subscriber, attachedStream: null, attachingStream: null };
      entries.set(id, entry);
      pendingUnsubscribes.delete(id);
      attachWindowListeners();
      ensureOpen();
      return () => {
        if (entries.get(id) !== entry) return;
        const wasServerAttached = entry.attachedStream !== null || entry.attachingStream !== null;
        entries.delete(id);
        if (entries.size === 0) {
          closeSource();
          detachWindowListeners();
          return;
        }
        if (wasServerAttached && streamId) {
          pendingUnsubscribes.add(id);
          scheduleFlush();
        }
      };
    },
    /** For tests: number of active subscribers and whether an EventSource is open. */
    debugState() {
      return { subscribers: entries.size, hasSource: source !== null, streamId };
    },
  };
}

export const terminalStreamClient = createTerminalStreamClient();
