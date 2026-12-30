import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });

// Through jiti: the module now imports the request classification, which Node's
// own loader cannot resolve from an extensionless specifier.
async function loadSubject() {
  return jiti.import("./browser-notifications.ts");
}

test("uses a service worker notification when a registration is available", async () => {
  const { showBrowserNotification } = await loadSubject();
  const shown = [];
  let constructorCalled = false;

  const delivery = await showBrowserNotification({
    title: "Session complete",
    body: "Task finished.",
    sessionUrl: "/?session=session-1",
    tag: "session-complete:session-1",
    onClick: () => assert.fail("service worker owns the click handler"),
  }, {
    createWindowNotification: () => {
      constructorCalled = true;
      throw new Error("unexpected constructor call");
    },
    getServiceWorkerRegistration: async () => ({
      showNotification: async (title, options) => shown.push({ title, options }),
    }),
    storage: null,
  });

  assert.equal(delivery, "service-worker");
  assert.equal(constructorCalled, false);
  // The service worker reads shownAt to keep the same completion's push quiet (#1515).
  const shownAt = shown[0]?.options.data.shownAt;
  assert.equal(typeof shownAt, "number");
  assert.deepEqual(shown, [{
    title: "Session complete",
    options: {
      body: "Task finished.",
      tag: "session-complete:session-1",
      renotify: true,
      data: { url: "/?session=session-1", shownAt },
    },
  }]);
});

test("falls back to a page notification and wires its click handler", async () => {
  const { showBrowserNotification } = await loadSubject();
  let notificationOptions;
  let clicked = false;
  let closed = false;
  const notification = {
    onclick: null,
    close: () => { closed = true; },
  };

  const delivery = await showBrowserNotification({
    title: "Session complete",
    body: "Task finished.",
    sessionUrl: "/?session=session-1",
    onClick: () => { clicked = true; },
  }, {
    createWindowNotification: (title, options) => {
      notificationOptions = { title, options };
      return notification;
    },
    getServiceWorkerRegistration: async () => {
      throw new Error("service worker unavailable");
    },
  });

  assert.equal(delivery, "window");
  // The Android app follows the url when the page that showed it is gone.
  assert.equal(notificationOptions.options.data.url, "/?session=session-1");
  assert.equal(notificationOptions.title, "Session complete");
  assert.equal(notificationOptions.options.body, "Task finished.");

  notification.onclick();
  assert.equal(closed, true);
  assert.equal(clicked, true);
});

test("silently skips notification when neither delivery mechanism works", async () => {
  const { showBrowserNotification } = await loadSubject();

  const delivery = await showBrowserNotification({
    title: "Session complete",
    body: "Task finished.",
    sessionUrl: "/",
    onClick: () => {},
  }, {
    createWindowNotification: () => {
      throw new TypeError("Illegal constructor");
    },
    getServiceWorkerRegistration: null,
  });

  assert.equal(delivery, null);
});

test("one event alerts once, whoever tells it first; a later task of the session alerts again", async (t) => {
  const { showBrowserNotification } = await loadSubject();
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const tray = [];
  let shown = 0;
  const registration = {
    getNotifications: async ({ tag }) => tray.filter((entry) => entry.tag === tag),
    showNotification: async (_title, { tag, body, data }) => { shown += 1; tray.splice(0, tray.length, { tag, body, data }); },
  };
  const stored = new Map();
  const storage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  const page = { createWindowNotification: () => { shown += 1; return {}; }, getServiceWorkerRegistration: async () => registration, storage };
  const tell = (options, environment = page) => showBrowserNotification({ title: "B", body: "Done", sessionUrl: "/", onClick: () => {}, ...options }, environment);

  // Shown by the push's service worker or by another page.
  tray.push({ tag: "done:b", body: "Done", data: { shownAt: Date.now() - 500 } });
  assert.equal(await tell({ tag: "done:b" }), "shown");
  t.mock.timers.tick(10_000);
  assert.equal(await tell({ tag: "done:b" }), "service-worker");
  t.mock.timers.tick(3_600_000);
  tray.splice(0, 1, { tag: "ask:1", data: { shownAt: Date.now() - 60_000 } });
  assert.equal(await tell({ tag: "ask:1", once: true }), "shown");
  assert.equal(shown, 1);

  // Another page told it and the person cleared it from the tray, or nothing lists what is shown.
  tray.length = 0;
  assert.equal(await tell({ tag: "ask:2", once: true }), "service-worker");
  tray.length = 0;
  t.mock.timers.tick(3_600_000);
  assert.equal(await tell({ tag: "ask:2", once: true }), "shown");
  const bare = { ...page, getServiceWorkerRegistration: null };
  assert.deepEqual([await tell({ tag: "done:c" }, bare), await tell({ tag: "done:c" }, bare), await tell({}, bare)], ["window", "shown", "window"]);
  t.mock.timers.tick(10_000);
  assert.equal(await tell({ tag: "done:c" }, bare), "window");
});

test("a session's next task within moments takes the place of the last, without a second alert", async (t) => {
  const { showBrowserNotification } = await loadSubject();
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  for (const listing of [true, false]) {
    let tray = [];
    const shown = [];
    const show = (_title, options) => { shown.push([options.body, options.renotify]); tray = [options]; };
    const stored = new Map();
    const environment = {
      createWindowNotification: (title, options) => { show(title, options); return {}; },
      getServiceWorkerRegistration: listing ? async () => ({ getNotifications: async () => tray, showNotification: async (...said) => show(...said) }) : null,
      storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    };
    const tell = (body) => showBrowserNotification({ title: "X", body, sessionUrl: "/", onClick: () => {}, tag: "done:x" }, environment);
    await tell("Finished");
    t.mock.timers.tick(500);
    assert.equal(await tell("Finished"), "shown", "the same task, told another way");
    t.mock.timers.tick(5_000);
    await tell("Failed");
    assert.equal(await tell("Failed"), "shown");
    assert.deepEqual(shown, [["Finished", true], ["Failed", false]], listing ? "listed" : "nothing lists what is shown");
    // Cleared by the person, who then does not know the news yet.
    tray = [];
    assert.equal(await tell("Failed"), "shown");
    await tell("Finished");
    assert.deepEqual(shown.at(-1), ["Finished", false]);
    t.mock.timers.tick(3_600_000);
  }
});

test("shows notifications when the page is hidden", async () => {
  const { shouldShowBrowserNotification } = await loadSubject();
  let focusChecked = false;

  assert.equal(shouldShowBrowserNotification({
    visibilityState: "hidden",
    hasFocus: () => {
      focusChecked = true;
      return true;
    },
  }), true);
  assert.equal(focusChecked, false);
});

test("shows notifications when the visible page is unfocused", async () => {
  const { shouldShowBrowserNotification } = await loadSubject();

  assert.equal(shouldShowBrowserNotification({
    visibilityState: "visible",
    hasFocus: () => false,
  }), true);
});

test("skips notifications only when the visible page is focused", async () => {
  const { shouldShowBrowserNotification } = await loadSubject();

  assert.equal(shouldShowBrowserNotification({
    visibilityState: "visible",
    hasFocus: () => true,
  }), false);
});

test("claims only blocking extension requests and deduplicates their ids", async () => {
  const { claimExtensionAttentionNotification } = await loadSubject();
  const notifiedIds = new Set();
  const confirmRequest = {
    type: "extension_ui_request",
    id: "confirm-1",
    method: "confirm",
    title: "Approve",
    message: "Continue?",
  };

  assert.equal(claimExtensionAttentionNotification(confirmRequest, notifiedIds), true);
  assert.equal(claimExtensionAttentionNotification(confirmRequest, notifiedIds), false);
  for (const request of [
    { type: "extension_ui_request", id: "select-1", method: "select", title: "Choose", options: ["A"] },
    { type: "extension_ui_request", id: "input-1", method: "input", title: "Enter value" },
    { type: "extension_ui_request", id: "editor-1", method: "editor", title: "Edit value" },
  ]) {
    assert.equal(claimExtensionAttentionNotification(request, notifiedIds), true);
  }
  assert.equal(claimExtensionAttentionNotification({
    type: "extension_ui_request",
    id: "notice-1",
    method: "notify",
    message: "Informational",
  }, notifiedIds), false);
  assert.equal(claimExtensionAttentionNotification({
    type: "extension_ui_request",
    id: "custom-closed",
    method: "custom",
    lines: [],
    closed: true,
  }, notifiedIds), false);
  assert.equal(claimExtensionAttentionNotification({
    type: "extension_ui_request",
    id: "custom-open",
    method: "custom",
    lines: ["Waiting for input"],
  }, notifiedIds), true);
  assert.deepEqual([...notifiedIds], ["confirm-1", "select-1", "input-1", "editor-1", "custom-open"]);
});
