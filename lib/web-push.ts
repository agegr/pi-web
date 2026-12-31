import { existsSync, mkdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import webpush from "web-push";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { enLocale } from "./i18n/messages/en";
import { getLocalePlugin } from "./i18n/registry";
import type { NotificationKind } from "./notification-preferences";
import { MAX_NOTIFICATION_BODY_CHARS } from "./notification-reply";
import { publishPush, type PushPayload } from "./push-feed";
import { getAgentDir } from "./session-reader";
import { sliceText } from "./text-cut";

/**
 * A browser's subscription. `turnComplete` / `needsInput` are its notification switches
 * (#2165): `false` means it turned that kind off; a record from before them has neither and
 * gets both.
 */
export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  locale: string;
  turnComplete?: boolean;
  needsInput?: boolean;
}

interface PushStateFile {
  vapidKeys: { publicKey: string; privateKey: string };
  subscriptions: PushSubscriptionRecord[];
}

interface WebPushEnvironment {
  send: (
    subscription: PushSubscriptionRecord,
    payload: string,
    vapidKeys: PushStateFile["vapidKeys"],
  ) => Promise<void>;
  loadState: () => PushStateFile | null;
  saveState: (state: PushStateFile) => void;
  generateVapidKeys: () => PushStateFile["vapidKeys"];
  /** The pages that listen get it too, with or without a subscription. */
  publish: typeof publishPush;
}

export interface WebPushNotifier {
  getVapidPublicKey: () => string;
  addSubscription: (subscription: PushSubscriptionRecord) => void;
  /** The browser turned notifications off; an endpoint not on record is ignored. */
  removeSubscription: (endpoint: string) => void;
  /**
   * A run ended: `title` (the session's title, sessionNotificationTitle()) titles it, else it reads
   * "Session complete"; the body is how its `reply` begins (runNotice()), without one that the task
   * finished, and for a run that `failed` only that, never what the error was.
   */
  notifySessionComplete: (sessionId: string, title?: string, failed?: boolean, reply?: string) => Promise<void>;
  /**
   * A run waits on a dialog: the session's title titles it (else "Pi needs your attention"),
   * what the dialog asks is the body (else "An extension is waiting for your input.").
   */
  notifySessionWaiting: (sessionId: string, title: string | undefined, requestId: string, message: string) => Promise<void>;
}

function stateFilePath(): string {
  return join(getAgentDir(), "web-push.json");
}

/**
 * VAPID subject must be a valid `mailto:` or `https:` URL. Apple's push
 * service rejects requests whose subject is not a syntactically valid URL
 * (e.g. the previously used `mailto:pi-web@localhost`, which Apple answers
 * with 403 BadJwtToken), so default to the project homepage and let operators
 * override it via PI_WEB_PUSH_SUBJECT.
 */
export function vapidSubject(): string {
  const configured = process.env.PI_WEB_PUSH_SUBJECT?.trim();
  if (configured) return configured;
  return "https://github.com/agegr/pi-web";
}

// Ask the push service to deliver immediately. Lower urgencies let idle
// devices (especially iOS) defer delivery to an arbitrary later window.
export const PUSH_OPTIONS = { TTL: 2419200, urgency: "high" as const };

function getDefaultEnvironment(): WebPushEnvironment {
  return {
    async send(subscription, payload, vapidKeys) {
      await webpush.sendNotification(
        { endpoint: subscription.endpoint, keys: subscription.keys },
        payload,
        {
          vapidDetails: {
            subject: vapidSubject(),
            publicKey: vapidKeys.publicKey,
            privateKey: vapidKeys.privateKey,
          },
          TTL: PUSH_OPTIONS.TTL,
          urgency: PUSH_OPTIONS.urgency,
        },
      );
    },
    loadState() {
      const path = stateFilePath();
      if (!existsSync(path)) return null;
      try {
        return JSON.parse(readFileSync(path, "utf8")) as PushStateFile;
      } catch {
        return null;
      }
    },
    saveState(state) {
      const path = stateFilePath();
      mkdirSync(dirname(path), { recursive: true });
      writePrivateFileAtomicSync(path, JSON.stringify(state));
    },
    generateVapidKeys: () => webpush.generateVAPIDKeys(),
    publish: publishPush,
  };
}

function pushStatusCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("statusCode" in error)) return undefined;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === "number" ? statusCode : undefined;
}

/**
 * Locale lookup for push payloads. The browser reports its UI locale when it
 * subscribes; unknown locales fall back to English.
 */
type PushTextKey = "sessionComplete" | "taskFinished" | "taskFailed" | "attentionNeeded" | "extensionInputNeeded";

/** Whether a subscription wants pushes of `kind`; only an explicit `false` opts out. */
export function subscriptionWants(subscription: PushSubscriptionRecord, kind: NotificationKind): boolean {
  return subscription[kind] !== false;
}

export function localeText(locale: string, key: PushTextKey): string {
  const messageKey = `i18n.${key}` as const;
  return getLocalePlugin(locale)?.messages[messageKey] || enLocale.messages[messageKey];
}

export function createWebPushNotifier(environment: WebPushEnvironment): WebPushNotifier {
  const state: PushStateFile = (() => {
    const loaded = environment.loadState();
    if (loaded?.vapidKeys?.publicKey && loaded.vapidKeys.privateKey) return loaded;
    return { vapidKeys: environment.generateVapidKeys(), subscriptions: [] };
  })();
  const saveState = () => {
    environment.saveState(state);
  };

  return {
    getVapidPublicKey() {
      saveState();
      return state.vapidKeys.publicKey;
    },
    addSubscription(subscription) {
      state.subscriptions = [
        ...state.subscriptions.filter((s) => s.endpoint !== subscription.endpoint),
        subscription,
      ];
      saveState();
    },
    removeSubscription(endpoint) {
      const kept = state.subscriptions.filter((s) => s.endpoint !== endpoint);
      if (kept.length === state.subscriptions.length) return;
      state.subscriptions = kept;
      saveState();
    },
    notifySessionComplete(sessionId, title, failed = false, reply) {
      return sendAll("turnComplete", (locale) => ({
        title: title ?? localeText(locale, "sessionComplete"),
        body: failed ? localeText(locale, "taskFailed") : reply || localeText(locale, "taskFinished"),
        url: `/?session=${encodeURIComponent(sessionId)}`,
        tag: `pi-session-complete:${sessionId}`,
      }));
    },
    notifySessionWaiting(sessionId, title, requestId, message) {
      return sendAll("needsInput", (locale) => ({
        title: title ?? localeText(locale, "attentionNeeded"),
        body: sliceText(message.trim(), 0, MAX_NOTIFICATION_BODY_CHARS) || localeText(locale, "extensionInputNeeded"),
        url: `/?session=${encodeURIComponent(sessionId)}`,
        // The page's own notification for this dialog (AppShell's handleAttentionNeeded) has the
        // same tag: one question, one alert.
        tag: `pi-extension-ui:${requestId}`,
        renotify: false,
      }));
    },
  };

  /**
   * To the open pages at once, then one push per subscription that wants `kind`, in its locale; a
   * subscription the push service no longer knows is dropped.
   */
  async function sendAll(kind: NotificationKind, payloadFor: (locale: string) => PushPayload): Promise<void> {
    environment.publish(kind, payloadFor);
    let pruned = false;
    for (const subscription of state.subscriptions.filter((s) => subscriptionWants(s, kind))) {
      try {
        await environment.send(
          subscription,
          JSON.stringify(payloadFor(subscription.locale)),
          state.vapidKeys,
        );
      } catch (error) {
        const statusCode = pushStatusCode(error);
        if (statusCode === 404 || statusCode === 410) {
          state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== subscription.endpoint);
          pruned = true;
        }
      }
    }
    if (pruned) saveState();
  }
}

declare global {
  var __piWebPushNotifier: Promise<WebPushNotifier> | undefined;
}

function getNotifier(): Promise<WebPushNotifier> {
  if (!globalThis.__piWebPushNotifier) {
    globalThis.__piWebPushNotifier = Promise.resolve().then(() => createWebPushNotifier(getDefaultEnvironment()));
  }
  return globalThis.__piWebPushNotifier;
}

export function getVapidPublicKey(): Promise<string> {
  return getNotifier().then((notifier) => notifier.getVapidPublicKey());
}

export function addSubscription(subscription: PushSubscriptionRecord): Promise<void> {
  return getNotifier().then((notifier) => notifier.addSubscription(subscription));
}

export function removeSubscription(endpoint: string): Promise<void> {
  return getNotifier().then((notifier) => notifier.removeSubscription(endpoint));
}

export async function notifySessionComplete(sessionId: string, title?: string, failed?: boolean, reply?: string): Promise<void> {
  const notifier = await getNotifier();
  await notifier.notifySessionComplete(sessionId, title, failed, reply);
}

export async function notifySessionWaiting(sessionId: string, title: string | undefined, requestId: string, message: string): Promise<void> {
  const notifier = await getNotifier();
  await notifier.notifySessionWaiting(sessionId, title, requestId, message);
}
