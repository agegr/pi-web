/**
 * Client-side Web Push subscription. Set up once the Notification permission
 * is granted; silently no-ops on unsupported browsers (e.g. iOS Safari < 16.4
 * or non-PWA contexts) so the existing in-page notification path keeps working
 * as a fallback.
 *
 * The notification switches (lib/notification-preferences.ts) decide what the
 * server pushes: the subscription carries the kinds it wants, and the master
 * switch off removes it. The service worker shows every push it gets (iOS
 * revokes a subscription whose push shows nothing), so nothing is filtered
 * there.
 */

import { pushNotificationKinds, type NotificationPreferences } from "./notification-preferences";

// The last subscription sent from this page and what it said; the same request is not sent again.
let sent: { request: string; promise: Promise<boolean> } | null = null;
// Subscribing and unsubscribing run one at a time, so a quick off and on lands in that order.
let queue: Promise<unknown> = Promise.resolve();

function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const run = queue.then(operation, operation);
  queue = run.catch(() => {});
  return run;
}

// Standard base64url → Uint8Array conversion for applicationServerKey.
function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return typeof window !== "undefined"
    && "serviceWorker" in navigator
    && "PushManager" in window
    && "Notification" in window;
}

/**
 * Subscribe this browser and send the subscription with the kinds it wants.
 * Does nothing while the master switch is off; sends again when the locale or
 * a kind changes (the server upserts by endpoint).
 */
export function setupPushSubscription(locale: string, preferences: NotificationPreferences): Promise<boolean> {
  if (!preferences.enabled || !isPushSupported() || Notification.permission !== "granted") return Promise.resolve(false);
  const kinds = pushNotificationKinds(preferences);
  const request = JSON.stringify({ locale, ...kinds });
  if (sent?.request === request) return sent.promise;

  const attempt = serialized(async () => {
    try {
      const configResponse = await fetch("/api/push/config");
      if (!configResponse.ok) return false;
      const { publicKey } = await configResponse.json() as { publicKey?: string };
      if (!publicKey) return false;

      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      const response = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: subscription.toJSON(), locale, ...kinds }),
      });
      return response.ok;
    } catch {
      return false;
    }
  });

  const entry = { request, promise: attempt };
  sent = entry;
  // Retry on the next trigger (e.g. the next permission grant) rather than
  // caching a transient failure forever.
  void attempt.then((ok) => {
    if (!ok && sent === entry) sent = null;
  });
  return attempt;
}

/**
 * The master switch went off: drop this browser's subscription on the server
 * and in the browser. A browser with none does nothing.
 */
export function removePushSubscription(): Promise<boolean> {
  if (!isPushSupported()) return Promise.resolve(false);
  sent = null;
  return serialized(async () => {
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription) return true;
      // The server's record first: if that request fails, the subscription stays and the next
      // page load (AppShell, master off) tries both again.
      const response = await fetch("/api/push/subscribe", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      if (!response.ok) return false;
      return await subscription.unsubscribe();
    } catch {
      return false;
    }
  });
}
