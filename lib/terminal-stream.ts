import { pageId, trackEventSource } from "./page-debug";
import { openEventStream, type EventStream } from "./shared-event-source";
import type { TerminalEvent } from "./terminal-manager";

export interface TerminalStreamListener {
  /** The output offset to resume from; undefined for all of the history. */
  offset(): number | undefined;
  /** The stream reached the server after none was open for this terminal. */
  open(): void;
  event(event: TerminalEvent | { type: "missing" }): void;
  /** The stream dropped; it reopens by itself, or when the page is back or online. */
  down(): void;
}

interface Entry { listener: TerminalStreamListener; attached: boolean }

type SourceLike = Pick<EventStream, "onopen" | "onmessage" | "onerror" | "close">;

const RETRY_MS = 2_000;

/**
 * All of a page's terminals on one EventSource (`/api/terminal/events`), so many open terminals
 * never take more than one of HTTP/1.1's six connections (#2323). A change to the set of
 * terminals reopens it with every terminal's offset; the server replays each from there, so no
 * output is lost or drawn twice, and a terminal already attached is not told it reconnected.
 */
export function createTerminalStream(
  openSource: (url: string) => SourceLike = (url) => trackEventSource("terminal", openEventStream(url), "terminals"),
  online: () => boolean = () => navigator.onLine,
) {
  const entries = new Map<string, Entry>();
  let source: SourceLike | null = null;
  let pending = false;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const close = () => {
    if (retry) clearTimeout(retry);
    retry = null;
    if (!source) return;
    source.onopen = source.onmessage = source.onerror = null;
    source.close();
    source = null;
  };
  const drop = () => {
    close();
    for (const entry of entries.values()) {
      entry.attached = false;
      entry.listener.down();
    }
  };
  const open = () => {
    pending = false;
    close();
    if (!entries.size || !online()) return;
    const query = new URLSearchParams({ holder: pageId() });
    for (const [id, { listener }] of entries) {
      const offset = listener.offset();
      query.append("t", offset === undefined ? id : `${id}:${offset}`);
    }
    // The browser would reconnect with the offsets it was opened with: this reopens itself instead.
    const next = openSource(`/api/terminal/events?${query}`);
    const included = new Set(entries.keys());
    source = next;
    next.onopen = () => {
      for (const [id, entry] of entries) {
        if (entry.attached || !included.has(id)) continue;
        entry.attached = true;
        entry.listener.open();
      }
    };
    next.onmessage = (message) => {
      const event = JSON.parse(message.data) as (TerminalEvent | { type: "missing" }) & { id: string };
      entries.get(event.id)?.listener.event(event);
    };
    next.onerror = () => {
      drop();
      retry = setTimeout(open, RETRY_MS);
    };
  };
  // A burst of changes (a reload restoring every tab) reopens once.
  const reopen = () => {
    if (pending) return;
    pending = true;
    queueMicrotask(open);
  };

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", drop);
    window.addEventListener("offline", drop);
    window.addEventListener("pageshow", (event) => { if (event.persisted) open(); });
    window.addEventListener("online", open);
  }

  return {
    /** Streams the terminal's events until the returned function runs. */
    subscribe(id: string, listener: TerminalStreamListener): () => void {
      const entry = { listener, attached: false };
      entries.set(id, entry);
      reopen();
      return () => {
        if (entries.get(id) !== entry) return;
        entries.delete(id);
        reopen();
      };
    },
  };
}

export const terminalStream = createTerminalStream();
