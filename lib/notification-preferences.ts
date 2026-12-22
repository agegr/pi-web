/**
 * Which notifications this browser wants (#2165). Kept per browser, as the
 * completion sound is: a browser's page notifications and its one push
 * subscription follow them. Every switch is on until turned off.
 */

/** The two kinds of notification: a run finished, or a run waits on a dialog. */
export type NotificationKind = "turnComplete" | "needsInput";

export interface NotificationPreferences {
  /** The master switch: off, no notification shows and the browser holds no push subscription. */
  enabled: boolean;
  turnComplete: boolean;
  needsInput: boolean;
}

/** What a push subscription records: the kinds the server sends it. */
export type PushNotificationKinds = Record<NotificationKind, boolean>;

export const NOTIFICATION_PREFERENCE_KEYS = {
  enabled: "pi-web:notifications",
  turnComplete: "pi-web:notify-turn-complete",
  needsInput: "pi-web:notify-needs-input",
} as const satisfies Record<keyof NotificationPreferences, string>;

/** Stored as "true" / "false"; anything but "false" (nothing stored, too) reads as on. */
export type StoredSwitch = "true" | "false";

export function parseStoredSwitch(raw: string | null): StoredSwitch {
  return raw === "false" ? "false" : "true";
}

/** Whether a page notification of `kind` may show. */
export function notificationAllowed(preferences: NotificationPreferences, kind: NotificationKind): boolean {
  return preferences.enabled && preferences[kind];
}

/** The kinds a push subscription asks the server for. */
export function pushNotificationKinds(preferences: NotificationPreferences): PushNotificationKinds {
  return { turnComplete: preferences.turnComplete, needsInput: preferences.needsInput };
}
