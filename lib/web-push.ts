import { existsSync, mkdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import webpush from "web-push";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { enLocale } from "./i18n/messages/en";
import { getLocalePlugin } from "./i18n/registry";
import { getAgentDir } from "./session-reader";
import { sliceText } from "./text-cut";

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  locale: string;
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
}

export interface WebPushNotifier {
  getVapidPublicKey: () => string;
  addSubscription: (subscription: PushSubscriptionRecord) => void;
  /** `sessionName` titles the notification; without one it reads "Session complete". */
  notifySessionComplete: (sessionId: string, sessionName?: string) => Promise<void>;
  /**
   * A run waits on a dialog: the session's name titles it (else "Pi needs your attention"),
   * what the dialog asks is the body (else "An extension is waiting for your input.").
   */
  notifySessionWaiting: (sessionId: string, sessionName: string | undefined, requestId: string, message: string) => Promise<void>;
}

/**
 * What the service worker shows. `renotify: false`: the tag names one event, so a notification
 * already showing it (the page's own, from its stream) is replaced without a second alert.
 */
type PushPayload = { title: string; body: string; url: string; tag: string; renotify?: false };

/** Longest body sent: a notification shows a line or two, and a push payload is capped at 4 KB. */
const MAX_PUSH_BODY_CHARS = 160;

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
type PushTextKey = "sessionComplete" | "taskFinished" | "attentionNeeded" | "extensionInputNeeded";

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
    notifySessionComplete(sessionId, sessionName) {
      return sendAll((locale) => ({
        title: sessionName ?? localeText(locale, "sessionComplete"),
        body: localeText(locale, "taskFinished"),
        url: `/?session=${encodeURIComponent(sessionId)}`,
        tag: `pi-session-complete:${sessionId}`,
      }));
    },
    notifySessionWaiting(sessionId, sessionName, requestId, message) {
      return sendAll((locale) => ({
        title: sessionName ?? localeText(locale, "attentionNeeded"),
        body: sliceText(message.trim(), 0, MAX_PUSH_BODY_CHARS) || localeText(locale, "extensionInputNeeded"),
        url: `/?session=${encodeURIComponent(sessionId)}`,
        // The page's own notification for this dialog (AppShell's handleAttentionNeeded) has the
        // same tag: one question, one alert.
        tag: `pi-extension-ui:${requestId}`,
        renotify: false,
      }));
    },
  };

  /** One push per subscription, in its locale; a subscription the push service no longer knows is dropped. */
  async function sendAll(payloadFor: (locale: string) => PushPayload): Promise<void> {
    if (state.subscriptions.length === 0) return;
    let pruned = false;
    for (const subscription of [...state.subscriptions]) {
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

export async function notifySessionComplete(sessionId: string, sessionName?: string): Promise<void> {
  const notifier = await getNotifier();
  await notifier.notifySessionComplete(sessionId, sessionName);
}

export async function notifySessionWaiting(sessionId: string, sessionName: string | undefined, requestId: string, message: string): Promise<void> {
  const notifier = await getNotifier();
  await notifier.notifySessionWaiting(sessionId, sessionName, requestId, message);
}
