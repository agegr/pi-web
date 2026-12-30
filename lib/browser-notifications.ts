import { getBrowserStorage } from "./browser-storage";
import { claimDoneChime, type DoneChimeStorage } from "./done-chime";
import { isBlockingExtensionUiRequest } from "./extension-ui-queue";
import type { BlockingExtensionUiRequest, ExtensionUiRequest } from "./types";

interface WindowNotificationLike {
  onclick: Notification["onclick"];
  close: () => void;
}

type ShownNotification = Pick<Notification, "body" | "data">;

interface ServiceWorkerRegistrationLike {
  showNotification: (title: string, options?: NotificationOptions) => Promise<void>;
  getNotifications?: (filter: { tag: string }) => Promise<ShownNotification[]>;
}

export interface BrowserNotificationEnvironment {
  createWindowNotification: (title: string, options?: NotificationOptions) => WindowNotificationLike;
  getServiceWorkerRegistration: (() => Promise<ServiceWorkerRegistrationLike | undefined>) | null;
  /** Shared by the browser's pages: what they showed. */
  storage: DoneChimeStorage | null;
}

export interface BrowserNotificationOptions {
  title: string;
  body: string;
  sessionUrl: string;
  onClick: () => void;
  tag?: string;
  /** The tag names one event, so it alerts once however late it is told again. */
  once?: boolean;
}

/** `shown`: another page, the push or this page's other way was first with the same event. */
export type NotificationDelivery = "service-worker" | "window" | "shown" | null;

/**
 * The page of a session, every page's notification stream and the push tell the same completion
 * moments apart; a later one with the same tag is a later task's. As public/sw.js.
 */
const SAME_EVENT_MS = 10_000;
export const SHOWN_NOTIFICATIONS_STORAGE_KEY = "pi-web:shown-notifications";

/** Pages of one browser look and show one after another, or both would find nothing shown. */
function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? locks.request("pi-web:notification", run) as Promise<T> : run();
}

type DocumentAttentionState = Pick<Document, "visibilityState" | "hasFocus">;

export function shouldShowBrowserNotification(
  attentionState: DocumentAttentionState = document,
): boolean {
  return attentionState.visibilityState !== "visible" || !attentionState.hasFocus();
}

// The classification lives with the request queues (lib/extension-ui-queue.ts),
// where the server's awaiting-input snapshot shares it.
export { isBlockingExtensionUiRequest };

export function claimExtensionAttentionNotification(
  request: ExtensionUiRequest,
  notifiedRequestIds: Set<string>,
): request is BlockingExtensionUiRequest {
  if (!isBlockingExtensionUiRequest(request) || notifiedRequestIds.has(request.id)) return false;
  notifiedRequestIds.add(request.id);
  return true;
}

function getBrowserEnvironment(): BrowserNotificationEnvironment {
  return {
    createWindowNotification: (title, options) => new Notification(title, options),
    getServiceWorkerRegistration: "serviceWorker" in navigator
      ? () => navigator.serviceWorker.getRegistration()
      : null,
    storage: getBrowserStorage(),
  };
}

export function showBrowserNotification(
  options: BrowserNotificationOptions,
  environment: BrowserNotificationEnvironment = getBrowserEnvironment(),
): Promise<NotificationDelivery> {
  return oneAtATime(() => show(options, environment));
}

/** What this page showed last, by tag: the browser lists nothing once it is cleared, Android's WebView never. */
const shownHere = new Map<string, ShownNotification>();

/** Whether this page is the first with the event: no page claimed it, and nothing shown is of it. */
function claim(tag: string, once: boolean, listed: ShownNotification[], storage: DoneChimeStorage | null): boolean {
  const since = once ? 0 : Date.now() - SAME_EVENT_MS;
  if (listed.some(({ data }) => typeof data?.shownAt === "number" && data.shownAt > since)) return false;
  return claimDoneChime([tag], since + 1, Date.now(), storage, SHOWN_NOTIFICATIONS_STORAGE_KEY);
}

async function show(
  { title, body, sessionUrl, onClick, tag, once = false }: BrowserNotificationOptions,
  environment: BrowserNotificationEnvironment,
): Promise<NotificationDelivery> {
  const registration = await environment.getServiceWorkerRegistration?.().catch(() => undefined);
  let renotify = true;
  if (tag) {
    const own = shownHere.get(tag);
    let listed = await registration?.getNotifications?.({ tag }).catch(() => []) ?? [];
    if (!listed.length && own) listed = [own];
    if (!claim(tag, once, listed, environment.storage)) {
      // The same event again. Unless it says something else: the session's next task, done or
      // failed within moments, takes the place of the last without a second alert, as in public/sw.js.
      if (once || !listed.length || listed.some((entry) => entry.body === body)) return "shown";
      renotify = false;
    }
  }
  // shownAt lets the service worker tell this completion's push from a later task's (#1515).
  const options: NotificationOptions = { body, data: { url: sessionUrl, shownAt: Date.now() }, ...(tag ? { tag, renotify } : {}) };
  if (tag && !once) shownHere.set(tag, { body, data: options.data });

  if (registration) {
    try {
      await registration.showNotification(title, options);
      return "service-worker";
    } catch {
      // Fall back to a page notification where the constructor is supported.
    }
  }

  try {
    const notification = environment.createWindowNotification(title, options);
    notification.onclick = () => {
      notification.close();
      onClick();
    };
    return "window";
  } catch {
    // Most mobile browsers expose Notification but require service-worker delivery.
    return null;
  }
}
