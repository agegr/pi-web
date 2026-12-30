import type { NotificationKind } from "./notification-preferences";

/**
 * The notifications the server pushes (lib/web-push.ts), for the pages that listen on
 * `/api/push/events`: they reach an open page without the browser vendor's push service. Server
 * only. `Symbol.for` + `globalThis`: each route bundle has its own copy of this module
 * (lib/file-watch-registry.ts).
 */

/** What a notification shows; `renotify: false` when its tag names one event (docs/agents/client-platform.md). */
export type PushPayload = { title: string; body: string; url: string; tag: string; renotify?: false };

/** `at` orders notifications, across a restart of the server too: a page that reconnects gets those after its last. */
export interface PushFeedItem {
  at: number;
  kind: NotificationKind;
  payloadFor: (locale: string) => PushPayload;
}

/** A page back after a while gets the latest; notifications of one session replace each other anyway. */
const KEPT = 50;

interface PushFeed {
  last: number;
  recent: PushFeedItem[];
  listeners: Set<(item: PushFeedItem) => void>;
}

const PUSH_FEED: symbol = Symbol.for("pi-web:push-feed");

function feed(): PushFeed {
  const store = globalThis as Record<symbol, unknown>;
  return (store[PUSH_FEED] ??= { last: Date.now(), recent: [], listeners: new Set() } satisfies PushFeed) as PushFeed;
}

export function publishPush(kind: NotificationKind, payloadFor: PushFeedItem["payloadFor"]): void {
  const state = feed();
  state.last = Math.max(Date.now(), state.last + 1);
  const item = { at: state.last, kind, payloadFor };
  state.recent = [...state.recent, item].slice(-KEPT);
  for (const listener of [...state.listeners]) listener(item);
}

/** `missed`: what came after `after`; `at`: where a page without an `after` starts. */
export function subscribePush(listener: (item: PushFeedItem) => void, after: number | null) {
  const state = feed();
  state.listeners.add(listener);
  return {
    at: state.last,
    missed: after === null ? [] : state.recent.filter((item) => item.at > after),
    unsubscribe: () => { state.listeners.delete(listener); },
  };
}
