import type { PushStreamEvent } from "@/app/api/push/events/route";
import { pageId, trackEventSource } from "./page-debug";
import { eventStreamsAreShared, openEventStream, type EventStream } from "./shared-event-source";

export type PushNotice = Extract<PushStreamEvent, { title: string }>;

interface PushStreamEnvironment {
  openSource: (url: string) => Pick<EventStream, "onopen" | "onmessage" | "onerror" | "close">;
  /**
   * Whether a hidden page may keep one more stream. Not where it takes one of the browser's six
   * connections, unless the browser has no push to fall back on (Android's WebView).
   */
  mayKeep: () => boolean;
  /** `false`: no use trying before the browser is back online. */
  online: () => boolean;
}

const RETRY_MS = 2_000;
const RETRY_MAX_MS = 60_000;

const hasWebPush = () => "PushManager" in window;

/** Whether this browser could show what the stream brings and keep it open while hidden. */
export function pushStreamSupported(): boolean {
  return "Notification" in window && (typeof SharedWorker !== "undefined" || !hasWebPush());
}

/**
 * Every session's notifications from the server, also while the page is hidden: the same ones as
 * the server's web push, without the browser vendor's service between. After a drop it goes on from
 * the last one it got. `start()` again does nothing while it runs.
 */
export function createPushStream(onNotice: (notice: PushNotice) => void, {
  openSource = (url) => trackEventSource("notifications", openEventStream(url)),
  mayKeep = () => eventStreamsAreShared() || !hasWebPush(),
  online = () => navigator.onLine,
}: Partial<PushStreamEnvironment> = {}) {
  let locale: string | null = null;
  let after: number | null = null;
  let source: ReturnType<PushStreamEnvironment["openSource"]> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let retryMs = RETRY_MS;

  const close = () => {
    if (retry) clearTimeout(retry);
    retry = null;
    if (!source) return;
    source.onopen = source.onmessage = source.onerror = null;
    source.close();
    source = null;
  };
  const stop = () => {
    close();
    locale = null;
    // Told nothing meanwhile, on purpose: switched on again, it does not go through what it missed.
    after = null;
  };
  const open = () => {
    close();
    if (locale === null || !online()) return;
    const query = new URLSearchParams({ holder: pageId(), locale });
    if (after !== null) query.set("after", String(after));
    const next = openSource(`/api/push/events?${query}`);
    source = next;
    next.onopen = () => {
      // The shared connection was not to be had: as before, web push alone. The next start() asks again.
      if (!mayKeep()) stop();
    };
    next.onmessage = (message) => {
      retryMs = RETRY_MS;
      const event = JSON.parse(message.data) as PushStreamEvent;
      after = event.at;
      if ("title" in event) onNotice(event);
    };
    next.onerror = () => {
      close();
      retry = setTimeout(open, retryMs);
      retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    };
  };

  return {
    start(nextLocale: string) {
      if (locale === nextLocale && (source || retry)) return;
      locale = nextLocale;
      open();
    },
    /** Back online, or back on the page: no wait for the retry. */
    retryNow() {
      retryMs = RETRY_MS;
      if (locale !== null && !source) open();
    },
    stop,
  };
}
