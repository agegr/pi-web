import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  NOTIFICATION_PREFERENCE_KEYS,
  notificationAllowed,
  parseStoredSwitch,
  pushNotificationKinds,
} = await createJiti(import.meta.url).import("./notification-preferences.ts");

const ALL_ON = { enabled: true, turnComplete: true, needsInput: true };

test("every switch is on until stored off", () => {
  assert.equal(parseStoredSwitch(null), "true");
  assert.equal(parseStoredSwitch("true"), "true");
  assert.equal(parseStoredSwitch("garbage"), "true");
  assert.equal(parseStoredSwitch("false"), "false");
  assert.equal(new Set(Object.values(NOTIFICATION_PREFERENCE_KEYS)).size, 3);
});

test("a page notification shows only with the master switch and its kind on", () => {
  assert.equal(notificationAllowed(ALL_ON, "turnComplete"), true);
  assert.equal(notificationAllowed(ALL_ON, "needsInput"), true);

  const noCompletion = { ...ALL_ON, turnComplete: false };
  assert.equal(notificationAllowed(noCompletion, "turnComplete"), false);
  assert.equal(notificationAllowed(noCompletion, "needsInput"), true);

  const noInput = { ...ALL_ON, needsInput: false };
  assert.equal(notificationAllowed(noInput, "turnComplete"), true);
  assert.equal(notificationAllowed(noInput, "needsInput"), false);

  // The master switch off silences both, whatever the kinds say.
  const off = { ...ALL_ON, enabled: false };
  assert.equal(notificationAllowed(off, "turnComplete"), false);
  assert.equal(notificationAllowed(off, "needsInput"), false);
});

test("a push subscription carries the two kinds, not the master switch", () => {
  assert.deepEqual(pushNotificationKinds({ enabled: true, turnComplete: false, needsInput: true }), {
    turnComplete: false,
    needsInput: true,
  });
});
