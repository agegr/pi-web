import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  const { createJiti } = await import("jiti");
  return createJiti(import.meta.url).import("./web-push.ts");
}

const { createWebPushNotifier, localeText } = await loadSubject();

function makeEnvironment({
  initialState = null,
  errorFor = () => null,
} = {}) {
  let state = initialState;
  let saved = null;
  const sent = [];

  const env = {
    send: async (subscription, payload, vapidKeys) => {
      sent.push({ subscription, payload, vapidKeys });
      const error = errorFor(subscription);
      if (error) throw error;
    },
    loadState: () => state,
    saveState: (s) => { saved = s; },
    generateVapidKeys: () => ({ publicKey: "pub-key", privateKey: "priv-key" }),
    publish: () => {},
  };

  return {
    notifier: createWebPushNotifier(env),
    sent,
    getSaved: () => saved,
  };
}

const SUB_EN = {
  endpoint: "https://push.example.com/en",
  keys: { p256dh: "p256dh-en", auth: "auth-en" },
  locale: "en",
};
const SUB_ZH = {
  endpoint: "https://push.example.com/zh",
  keys: { p256dh: "p256dh-zh", auth: "auth-zh" },
  locale: "zh-CN",
};

test("generates and persists VAPID keys when no state exists", () => {
  const { notifier, getSaved } = makeEnvironment();

  assert.equal(notifier.getVapidPublicKey(), "pub-key");
  assert.deepEqual(getSaved(), {
    vapidKeys: { publicKey: "pub-key", privateKey: "priv-key" },
    subscriptions: [],
  });
});

test("reuses persisted VAPID keys", () => {
  const { notifier } = makeEnvironment({
    initialState: {
      vapidKeys: { publicKey: "persisted-pub", privateKey: "persisted-priv" },
      subscriptions: [],
    },
  });

  assert.equal(notifier.getVapidPublicKey(), "persisted-pub");
});

test("addSubscription upserts by endpoint and persists", () => {
  const { notifier, getSaved } = makeEnvironment();

  notifier.addSubscription(SUB_EN);
  notifier.addSubscription(SUB_ZH);
  notifier.addSubscription({ ...SUB_EN, locale: "zh-CN" });

  const saved = getSaved();
  assert.equal(saved.subscriptions.length, 2);
  const updated = saved.subscriptions.find((s) => s.endpoint === SUB_EN.endpoint);
  assert.equal(updated.locale, "zh-CN");
});

test("addSubscription persists even after getVapidPublicKey already saved", () => {
  const { notifier, getSaved } = makeEnvironment();

  notifier.getVapidPublicKey(); // first save
  notifier.addSubscription(SUB_EN);

  assert.equal(getSaved().subscriptions.length, 1);
});

test("notifySessionComplete sends localized payloads with the session name", async () => {
  const { notifier, sent } = makeEnvironment();
  notifier.addSubscription(SUB_EN);
  notifier.addSubscription(SUB_ZH);

  await notifier.notifySessionComplete("session-1", "My session");

  assert.equal(sent.length, 2);
  const en = sent.find((s) => s.subscription.endpoint === SUB_EN.endpoint);
  const zh = sent.find((s) => s.subscription.endpoint === SUB_ZH.endpoint);
  assert.deepEqual(JSON.parse(en.payload), {
    title: "My session",
    body: "Task finished.",
    url: "/?session=session-1",
    tag: "pi-session-complete:session-1",
  });
  assert.deepEqual(JSON.parse(zh.payload), {
    title: "My session",
    body: "任务已完成。",
    url: "/?session=session-1",
    tag: "pi-session-complete:session-1",
  });
});

test("notifySessionComplete falls back to the localized generic title", async () => {
  const { notifier, sent } = makeEnvironment();
  notifier.addSubscription(SUB_ZH);

  await notifier.notifySessionComplete("unknown-session");

  assert.deepEqual(JSON.parse(sent[0].payload), {
    title: "任务完成",
    body: "任务已完成。",
    url: "/?session=unknown-session",
    tag: "pi-session-complete:unknown-session",
  });
});

test("a failed run's push says it stopped with an error, in the subscription's language", async () => {
  const { notifier, sent } = makeEnvironment();
  notifier.addSubscription(SUB_EN);
  notifier.addSubscription(SUB_ZH);

  await notifier.notifySessionComplete("session-1", "Fix CI", true);

  assert.deepEqual(sent.map((s) => JSON.parse(s.payload)), [
    { title: "Fix CI", body: "Task stopped with an error.", url: "/?session=session-1", tag: "pi-session-complete:session-1" },
    { title: "Fix CI", body: "任务因出错而停止。", url: "/?session=session-1", tag: "pi-session-complete:session-1" },
  ]);
});

test("a finished run's push says how its reply begins, a failed one's never", async () => {
  const { notifier, sent } = makeEnvironment();
  notifier.addSubscription(SUB_ZH);

  await notifier.notifySessionComplete("session-1", "Fix CI", false, "The lint step passes now.");
  await notifier.notifySessionComplete("session-1", "Fix CI", true, "The lint");

  assert.deepEqual(sent.map((s) => JSON.parse(s.payload).body), ["The lint step passes now.", "任务因出错而停止。"]);
});

test("notifySessionComplete prunes subscriptions dropped by the push service", async () => {
  const { notifier, sent, getSaved } = makeEnvironment({
    errorFor: (subscription) => subscription.endpoint === SUB_ZH.endpoint ? { statusCode: 410 } : null,
  });
  notifier.addSubscription(SUB_EN);
  notifier.addSubscription(SUB_ZH);

  await notifier.notifySessionComplete("session-1");

  assert.equal(sent.length, 2);
  const saved = getSaved();
  assert.deepEqual(saved.subscriptions.map((s) => s.endpoint), [SUB_EN.endpoint]);
});

test("localeText falls back to English for unknown locales", () => {
  assert.equal(localeText("zh-TW", "taskFinished"), "任務已完成。");
  assert.equal(localeText("zh-TW", "sessionComplete"), "工作階段已完成");
  assert.equal(localeText("zh-CN", "taskFinished"), "任务已完成。");
  assert.equal(localeText("ja", "taskFinished"), "Task finished.");
  assert.equal(localeText("en", "sessionComplete"), "Session complete");
});

test("push requests immediate delivery with a long TTL", async () => {
  const { PUSH_OPTIONS } = await loadSubject();

  // iOS may defer non-high-urgency pushes to an arbitrary later window.
  assert.equal(PUSH_OPTIONS.urgency, "high");
  assert.equal(PUSH_OPTIONS.TTL, 2419200);
});

test("vapidSubject defaults to a valid https URL, not mailto:localhost", async () => {
  const { vapidSubject } = await loadSubject();
  const subject = vapidSubject();
  assert.doesNotMatch(subject, /@localhost$/);
  assert.ok(subject.startsWith("https://") || subject.startsWith("mailto:"), subject);
});

test("a waiting push carries the dialog's message, the session name and the page notification's tag", async () => {
  const { notifier, sent } = makeEnvironment({ initialState: { vapidKeys: { publicKey: "p", privateKey: "k" }, subscriptions: [SUB_EN, SUB_ZH] } });
  await notifier.notifySessionWaiting("s1", "Fix CI", "req-7", "Delete build/?");
  await notifier.notifySessionWaiting("s/2", undefined, "req-8", "");
  const payloads = sent.map((entry) => JSON.parse(entry.payload));
  assert.deepEqual(payloads, [
    { title: "Fix CI", body: "Delete build/?", url: "/?session=s1", tag: "pi-extension-ui:req-7", renotify: false },
    { title: "Fix CI", body: "Delete build/?", url: "/?session=s1", tag: "pi-extension-ui:req-7", renotify: false },
    { title: "Pi needs your attention", body: "An extension is waiting for your input.", url: "/?session=s%2F2", tag: "pi-extension-ui:req-8", renotify: false },
    { title: "Pi 需要你的操作", body: "扩展正在等待你的输入。", url: "/?session=s%2F2", tag: "pi-extension-ui:req-8", renotify: false },
  ]);
});

test("a waiting push cuts a long message", async () => {
  const { notifier, sent } = makeEnvironment({ initialState: { vapidKeys: { publicKey: "p", privateKey: "k" }, subscriptions: [SUB_EN] } });
  await notifier.notifySessionWaiting("s1", "Fix CI", "req-9", "x".repeat(500));
  assert.equal(JSON.parse(sent[0].payload).body.length, 160);
});

test("each kind goes only to the subscriptions that kept it on (#2165)", async () => {
  const onlyDone = { ...SUB_EN, endpoint: "https://push.example.com/done", turnComplete: true, needsInput: false };
  const onlyInput = { ...SUB_EN, endpoint: "https://push.example.com/input", turnComplete: false, needsInput: true };
  const { notifier, sent } = makeEnvironment({
    initialState: { vapidKeys: { publicKey: "p", privateKey: "k" }, subscriptions: [onlyDone, onlyInput] },
  });

  await notifier.notifySessionComplete("s1", "Fix CI");
  assert.deepEqual(sent.map((entry) => entry.subscription.endpoint), [onlyDone.endpoint]);

  sent.length = 0;
  await notifier.notifySessionWaiting("s1", "Fix CI", "req-1", "Proceed?");
  assert.deepEqual(sent.map((entry) => entry.subscription.endpoint), [onlyInput.endpoint]);
});

test("a subscription recorded before the switches gets both kinds", async () => {
  const { notifier, sent } = makeEnvironment({
    initialState: { vapidKeys: { publicKey: "p", privateKey: "k" }, subscriptions: [SUB_EN] },
  });

  await notifier.notifySessionComplete("s1");
  await notifier.notifySessionWaiting("s1", undefined, "req-1", "Proceed?");
  assert.equal(sent.length, 2);
});

test("addSubscription replaces a subscription's kinds; removeSubscription forgets it", () => {
  const { notifier, getSaved } = makeEnvironment();
  notifier.addSubscription({ ...SUB_EN, turnComplete: true, needsInput: true });
  notifier.addSubscription(SUB_ZH);
  notifier.addSubscription({ ...SUB_EN, turnComplete: false, needsInput: true });
  assert.deepEqual(
    getSaved().subscriptions.map(({ endpoint, turnComplete, needsInput }) => ({ endpoint, turnComplete, needsInput })),
    [
      { endpoint: SUB_ZH.endpoint, turnComplete: undefined, needsInput: undefined },
      { endpoint: SUB_EN.endpoint, turnComplete: false, needsInput: true },
    ],
  );

  notifier.removeSubscription(SUB_EN.endpoint);
  assert.deepEqual(getSaved().subscriptions.map((s) => s.endpoint), [SUB_ZH.endpoint]);
  notifier.removeSubscription("https://push.example.com/unknown");
  assert.deepEqual(getSaved().subscriptions.map((s) => s.endpoint), [SUB_ZH.endpoint]);
});

test("a waiting push never cuts an emoji in half", async () => {
  const { notifier, sent } = makeEnvironment({ initialState: { vapidKeys: { publicKey: "p", privateKey: "k" }, subscriptions: [SUB_EN] } });
  await notifier.notifySessionWaiting("s1", "Fix CI", "req-10", `${"x".repeat(159)}\u{1F680} deploy?`);
  assert.equal(JSON.parse(sent[0].payload).body, "x".repeat(159));
});
