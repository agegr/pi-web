import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createJiti } from "jiti";

const listeners = new Map();
globalThis.self = {
  location: {
    href: "https://pi.test/sw.js?v=test",
    origin: "https://pi.test",
  },
  addEventListener: (type, listener) => listeners.set(type, listener),
  clients: null,
};

await import("./sw.js");

function dispatchNotificationClick(data) {
  let pending;
  let closed = false;
  listeners.get("notificationclick")({
    notification: {
      data,
      close: () => { closed = true; },
    },
    waitUntil: (promise) => { pending = promise; },
  });
  return { pending, wasClosed: () => closed };
}

function dispatchPush(payload, clients, getNotifications = async () => []) {
  let pending;
  const shown = [];
  self.clients = {
    matchAll: async () => clients,
    openWindow: async () => assert.fail("push must not open windows"),
  };
  self.registration = {
    showNotification: async (title, options) => { shown.push({ title, options }); },
    getNotifications,
  };
  listeners.get("push")({
    data: { json: () => payload },
    waitUntil: (promise) => { pending = promise; },
  });
  return { pending, shown };
}

test("push always shows a notification, even when a window is visible", async () => {
  const event = dispatchPush(
    {
      title: "Session complete",
      body: "Task finished.",
      url: "/?session=session-1",
      tag: "pi-session-complete:session-1",
    },
    [
      { url: "https://pi.test/?session=other", visibilityState: "hidden" },
      { url: "https://pi.test/?session=session-1", visibilityState: "visible" },
    ],
  );
  await event.pending;

  // iOS revokes the push subscription when a push is handled without a
  // notification, so the notification must never be suppressed.
  assert.equal(event.shown.length, 1);
  const shownAt = event.shown[0].options.data.shownAt;
  assert.equal(typeof shownAt, "number");
  assert.deepEqual(event.shown, [{
    title: "Session complete",
    options: {
      body: "Task finished.",
      data: { url: "/?session=session-1", shownAt },
      tag: "pi-session-complete:session-1",
      renotify: true,
    },
  }]);
});

const completionPush = {
  title: "Session complete",
  body: "Task finished.",
  url: "/?session=session-1",
  tag: "pi-session-complete:session-1",
};

function existingNotifications(list) {
  return async ({ tag }) => list.filter((notification) => notification.tag === tag);
}

test("push quietly replaces the page's notification of the same completion (#1515)", async () => {
  const event = dispatchPush(completionPush, [], existingNotifications([
    { tag: "pi-session-complete:session-1", data: { url: "/?session=session-1", shownAt: Date.now() - 600 } },
  ]));
  await event.pending;

  // Still shown, which iOS requires, but without a second alert.
  assert.equal(event.shown.length, 1);
  assert.equal(event.shown[0].options.tag, "pi-session-complete:session-1");
  assert.equal(event.shown[0].options.renotify, false);
});

test("push alerts again over an earlier task's notification (#701)", async () => {
  const event = dispatchPush(completionPush, [], existingNotifications([
    { tag: "pi-session-complete:session-1", data: { url: "/?session=session-1", shownAt: Date.now() - 60_000 } },
    { tag: "pi-session-complete:session-1", data: { url: "/?session=session-1" } },
    { tag: "pi-session-complete:session-2", data: { url: "/?session=session-2", shownAt: Date.now() } },
  ]));
  await event.pending;

  assert.equal(event.shown.length, 1);
  assert.equal(event.shown[0].options.renotify, true);
});

test("a dialog's push replaces the page's notification of that dialog quietly, however old", async () => {
  const listed = [];
  const event = dispatchPush(
    { title: "Fix CI", body: "Delete build/?", url: "/?session=s1", tag: "pi-extension-ui:req-7", renotify: false },
    [],
    async (filter) => { listed.push(filter); return []; },
  );
  await event.pending;

  assert.equal(event.shown.length, 1);
  assert.equal(event.shown[0].options.tag, "pi-extension-ui:req-7");
  assert.equal(event.shown[0].options.renotify, false);
  assert.deepEqual(listed, [], "no lookup: the tag names one dialog");
});

test("push alerts when the browser cannot list notifications", async () => {
  const event = dispatchPush(completionPush, [], async () => { throw new Error("unsupported"); });
  await event.pending;

  assert.equal(event.shown.length, 1);
  assert.equal(event.shown[0].options.renotify, true);
});

test("push for the session in front of the person is shown without a sound", async (t) => {
  const { createFrontSession } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("../lib/front-session.ts");
  const held = [];
  const locks = { query: async () => ({ held }), request: async (name, _options, run) => { held.push({ name }); await run(); } };
  self.navigator = { locks };
  t.after(() => { delete self.navigator; });
  createFrontSession(locks, () => true).show("session-1");

  const event = dispatchPush(completionPush, []);
  await event.pending;
  assert.equal(event.shown.length, 1, "iOS wants every push shown");
  assert.equal(event.shown[0].options.silent, true);
  assert.equal(event.shown[0].options.renotify, undefined);
  assert.equal(event.shown[0].options.tag, completionPush.tag);

  const other = dispatchPush({ ...completionPush, url: "/?session=session-2", tag: "pi-session-complete:session-2" }, []);
  await other.pending;
  assert.equal(other.shown[0].options.silent, undefined);
  assert.equal(other.shown[0].options.renotify, true);
});

test("push ignores malformed payloads", async () => {
  const event = dispatchPush(
    { title: "", body: 42 },
    [],
  );
  await event.pending;

  assert.deepEqual(event.shown, []);
});

test("notification click focuses an existing client at the session URL", async () => {
  const calls = [];
  const focusedClient = {
    url: "https://pi.test/?session=session-1",
    focus: async () => { calls.push("focus"); },
    navigate: async () => assert.fail("exact client should not navigate"),
  };
  self.clients = {
    matchAll: async () => [focusedClient],
    openWindow: async () => assert.fail("existing client should be reused"),
  };

  const event = dispatchNotificationClick({ url: "/?session=session-1" });
  await event.pending;

  assert.equal(event.wasClosed(), true);
  assert.deepEqual(calls, ["focus"]);
});

test("notification click navigates an existing client to the session", async () => {
  const calls = [];
  const navigatedClient = {
    focus: async () => { calls.push("focus"); },
  };
  const existingClient = {
    url: "https://pi.test/?session=other-session",
    navigate: async (url) => {
      calls.push(["navigate", url]);
      return navigatedClient;
    },
    focus: async () => assert.fail("the navigated client should be focused"),
  };
  self.clients = {
    matchAll: async () => [existingClient],
    openWindow: async () => assert.fail("existing client should be reused"),
  };

  const event = dispatchNotificationClick({ url: "/?session=session-1" });
  await event.pending;

  assert.deepEqual(calls, [
    ["navigate", "https://pi.test/?session=session-1"],
    "focus",
  ]);
});

test("notification click opens a window and rejects cross-origin targets", async () => {
  const opened = [];
  self.clients = {
    matchAll: async () => [],
    openWindow: async (url) => { opened.push(url); },
  };

  const event = dispatchNotificationClick({ url: "https://example.com/redirect" });
  await event.pending;

  assert.deepEqual(opened, ["https://pi.test/"]);
});

// A reachable port backed by a dead upstream answers nothing at all, so these
// tests drive fetch() with a stub that only settles once the worker aborts it.
function installOfflineStub() {
  const offline = new Response("<!doctype html><title>Pi Web is offline</title>", {
    status: 200,
    headers: { "Content-Type": "text/html" },
  });
  globalThis.caches = {
    match: async (request) => ((typeof request === "string" ? request : request.url).endsWith("/offline.html")
      ? offline
      : undefined),
    open: async () => ({ put: async () => {} }),
  };
}

function dispatchFetch(url, { mode = "cors", method = "GET" } = {}) {
  let pending;
  const background = [];
  const request = new Request(url, { method });
  Object.defineProperty(request, "mode", { value: mode });
  listeners.get("fetch")({
    request,
    respondWith: (promise) => { pending = promise; },
    waitUntil: (promise) => { background.push(promise); },
  });
  return { pending, background };
}

test("install precaches offline assets but not the runtime manifest", async () => {
  let pending;
  let precached;
  let skipped = false;
  globalThis.caches = {
    open: async () => ({ addAll: async (urls) => { precached = urls; } }),
  };
  self.skipWaiting = async () => { skipped = true; };
  listeners.get("install")({ waitUntil: (promise) => { pending = promise; } });
  await pending;

  assert.deepEqual(precached, [
    "/offline.html",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/icons/apple-touch-icon.png",
  ]);
  assert.equal(skipped, true);
});

test("manifest requests bypass the worker even with query strings and old cached entries", async () => {
  const stale = new Response('{"name":"Old Pi"}');
  let cacheReads = 0;
  globalThis.caches = {
    match: async () => { cacheReads++; return stale.clone(); },
    open: async () => assert.fail("manifest must not be cached"),
  };
  const networkRequests = [];
  globalThis.fetch = async (request) => {
    networkRequests.push(request.url);
    return new Response('{"name":"New Pi"}');
  };

  for (const path of ["/manifest.webmanifest", "/manifest.webmanifest?v=old"]) {
    for (const mode of ["cors", "navigate"]) {
      const url = `https://pi.test${path}`;
      const { pending, background } = dispatchFetch(url, { mode });
      assert.equal(pending, undefined, "no respondWith: leave the request to the browser");
      assert.deepEqual(background, []);
      // Model the browser's normal network fallback when respondWith is absent.
      const response = await fetch(new Request(url));
      assert.deepEqual(await response.json(), { name: "New Pi" });
    }
  }
  assert.equal(cacheReads, 0, "old cached manifests must never be read");
  assert.equal(networkRequests.length, 4);
});

/** fetch() that never settles until the signal it was handed is aborted. */
function installHungNetwork() {
  let aborted = false;
  globalThis.fetch = (_request, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
        reject(new DOMException("The operation was aborted.", "AbortError"));
      });
    });
  return () => aborted;
}

/**
 * Let a handler's await chain reach its fetch (and schedule its timer) before
 * the fake clock is ticked. setImmediate is not faked, unlike setTimeout.
 */
const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

test("a stalled navigation falls back to offline.html", async () => {
  installOfflineStub();
  const wasAborted = installHungNetwork();

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { pending } = dispatchFetch("https://pi.test/", { mode: "navigate" });
    await flushMicrotasks();
    mock.timers.tick(8000);
    const response = await pending;

    assert.equal(wasAborted(), true, "a hung upstream must be aborted, not awaited forever");
    assert.match(await response.text(), /Pi Web is offline/);
  } finally {
    mock.timers.reset();
  }
});

test("a stalled static asset request is bounded as well", async () => {
  installOfflineStub();
  const wasAborted = installHungNetwork();

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { pending } = dispatchFetch("https://pi.test/_next/static/chunks/app.js");
    // cacheFirst awaits the cache lookup before it reaches the network.
    await flushMicrotasks();
    mock.timers.tick(8000);

    assert.equal(wasAborted(), true);
    await assert.rejects(pending, /abort/i);
  } finally {
    mock.timers.reset();
  }
});

test("a cache miss responds before the cache write finishes", async () => {
  let releaseWrite;
  let writeStarted = false;
  globalThis.caches = {
    match: async () => undefined,
    open: async () => ({
      put: () => {
        writeStarted = true;
        return new Promise((resolve) => { releaseWrite = resolve; });
      },
    }),
  };
  // fetch() to a same-origin URL yields type "basic"; a constructed Response
  // defaults to "default", which cacheFirst deliberately skips.
  globalThis.fetch = async () => {
    const response = new Response("chunk", {
      status: 200,
      headers: { "Content-Type": "text/javascript" },
    });
    Object.defineProperty(response, "type", { value: "basic" });
    return response;
  };

  const { pending, background } = dispatchFetch("https://pi.test/_next/static/chunks/app.js");
  const response = await pending;

  // The regression this guards: the SW script URL is versioned, so a version
  // bump leaves the cache cold and every chunk misses at once. Awaiting each
  // write held the responses behind Cache Storage I/O, which pushed
  // navigations past the offline-fallback budget even though the server was
  // healthy. The response must never wait for the write.
  assert.equal(await response.text(), "chunk");

  await flushMicrotasks();
  assert.equal(writeStarted, true, "the write must still happen");
  assert.equal(background.length, 1, "the write must be kept alive with waitUntil");

  releaseWrite();
  await background[0];
});

test("a response that arrives in time is not cut off mid-stream", async () => {
  installOfflineStub();
  let signal;
  globalThis.fetch = async (_request, init) => {
    signal = init.signal;
    return new Response("<!doctype html><title>Pi Web</title>", {
      status: 200,
      headers: { "Content-Type": "text/html" },
    });
  };

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { pending } = dispatchFetch("https://pi.test/", { mode: "navigate" });
    const response = await pending;
    // The budget only covers time to first byte: a long-lived body keeps
    // streaming past it (Next.js streams its SSR payload).
    mock.timers.tick(60000);

    assert.equal(signal.aborted, false);
    assert.match(await response.text(), /<title>Pi Web<\/title>/);
  } finally {
    mock.timers.reset();
  }
});
