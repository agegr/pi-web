const CACHE_PREFIX = "pi-web";
const CACHE_VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const STATIC_CACHE = `${CACHE_PREFIX}-static-${CACHE_VERSION}`;
const OFFLINE_URL = "/offline.html";
const PRECACHE_URLS = [
  OFFLINE_URL,
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];
// A reachable port backed by a dead upstream accepts the connection and then
// never answers: fetch() neither resolves nor rejects, so the navigation hangs
// forever instead of falling back to offline.html. Bound every network wait.
const NAVIGATION_TIMEOUT_MS = 8000;
const ASSET_TIMEOUT_MS = 8000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(`${CACHE_PREFIX}-`) && key !== STATIC_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Session data and live agent traffic must always come from the local server.
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  // The manifest is runtime configuration. Bypass even entries left in an old
  // cache, including requests with a query string or navigation mode.
  if (url.pathname === "/manifest.webmanifest") return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetchWithTimeout(request, NAVIGATION_TIMEOUT_MS).catch(async () => {
        const fallback = await caches.match(OFFLINE_URL);
        return fallback ?? Response.error();
      }),
    );
    return;
  }

  const isStaticAsset =
    url.pathname.startsWith("/_next/static/") ||
    PRECACHE_URLS.includes(url.pathname);

  if (isStaticAsset) {
    event.respondWith(cacheFirst(request, event));
  }
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    // Ignore malformed or missing push payloads.
  }
  const { title, body, url, tag, renotify } = payload;
  if (typeof title !== "string" || !title || typeof body !== "string" || !body) return;

  // Always surface a system notification. iOS revokes the push subscription
  // when a service worker handles a push without showing a notification, so
  // suppressing the notification while a window is visible poisons the
  // subscription in the background-delivery case. Notifications sharing a tag
  // replace each other instead of stacking, so a visible window merely sees
  // the completion notification re-appear.
  event.waitUntil(showPushNotification(title, body, url, tag, renotify !== false));
});

// An open page announces a completion itself from its event stream, and the
// push for the same completion lands a moment later. Both carry the session's
// tag; with renotify the push replaced the page's notification and alerted a
// second time (#1515). A same-tag notification shown this recently is that
// completion's, so the push replaces it quietly. An older one belongs to an
// earlier task and the push alerts again (#701).
// A push that says `renotify: false` has a tag naming one event (a dialog's request id): a
// notification already showing it, however old, is that event's, so it is replaced quietly.
const RECENT_NOTIFICATION_MS = 10000;

async function showPushNotification(title, body, url, tag, tagMayRepeat) {
  const shownAt = Date.now();
  const data = { url: typeof url === "string" && url ? url : "/", shownAt };
  // Shown all the same, for iOS, but the person is looking at it already.
  if (await isSessionInFront(data.url)) {
    return self.registration.showNotification(title, { body, data, silent: true, ...(typeof tag === "string" && tag ? { tag } : {}) });
  }
  if (typeof tag !== "string" || !tag) {
    return self.registration.showNotification(title, { body, data });
  }
  const renotify = tagMayRepeat && !(await hasRecentNotification(tag, shownAt));
  return self.registration.showNotification(title, { body, data, tag, renotify });
}

// The page in front holds a lock named after its session (lib/front-session.ts).
async function isSessionInFront(url) {
  try {
    const sessionId = new URL(url, self.location.origin).searchParams.get("session");
    const { held } = await self.navigator.locks.query();
    return held.some(({ name }) => name === `pi-web:session-in-front:${sessionId}`);
  } catch {
    return false; // No Web Locks: as before.
  }
}

async function hasRecentNotification(tag, now) {
  try {
    const notifications = await self.registration.getNotifications({ tag });
    return notifications.some((notification) => {
      const shownAt = notification.data?.shownAt;
      return typeof shownAt === "number" && now - shownAt >= 0 && now - shownAt < RECENT_NOTIFICATION_MS;
    });
  } catch {
    return false;
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const requestedUrl = typeof event.notification.data?.url === "string"
    ? event.notification.data.url
    : "/";
  let targetUrl = new URL("/", self.location.origin);
  try {
    const candidate = new URL(requestedUrl, self.location.origin);
    if (candidate.origin === self.location.origin) targetUrl = candidate;
  } catch {
    // Keep the root URL when notification data is malformed.
  }

  event.waitUntil(focusOrOpenWindow(targetUrl.href));
});

async function focusOrOpenWindow(targetUrl) {
  const windowClients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const exactClient = windowClients.find((client) => client.url === targetUrl);
  const candidates = exactClient
    ? [exactClient, ...windowClients.filter((client) => client !== exactClient)]
    : windowClients;

  for (const client of candidates) {
    try {
      const targetClient = client.url === targetUrl
        ? client
        : (await client.navigate(targetUrl)) ?? client;
      await targetClient.focus();
      return;
    } catch {
      // The window may have closed between matchAll and focus; try the next one.
    }
  }

  await self.clients.openWindow(targetUrl);
}

/**
 * Fetch with a ceiling on the wait for the response headers (time to first
 * byte). The timer is cleared as soon as they arrive, so a response that
 * streams a long body — Next.js streams SSR output — is never cut off
 * mid-stream.
 */
async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(request, event) {
  const cached = await caches.match(request);
  if (cached) return cached;

  const response = await fetchWithTimeout(request, ASSET_TIMEOUT_MS);
  if (response.ok && response.type === "basic") {
    // Deliberately NOT awaited before returning the response.
    //
    // The SW script URL is versioned (?v=<app version>), so every upgrade
    // starts a fresh cache: the first load after an upgrade misses on every
    // chunk and writes them all at once. Awaiting each write here held every
    // response behind Cache Storage I/O, which stalled navigations past
    // NAVIGATION_TIMEOUT_MS — the browser showed the offline page while the
    // local server was perfectly healthy. waitUntil keeps this worker alive
    // until the write finishes without blocking the response.
    const copy = response.clone();
    event.waitUntil(
      caches
        .open(STATIC_CACHE)
        .then((cache) => cache.put(request, copy))
        .catch(() => {
          // A failed write only costs one network re-fetch next time.
        }),
    );
  }
  return response;
}
