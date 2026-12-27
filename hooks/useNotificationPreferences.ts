import { useMemo } from "react";
import {
  NOTIFICATION_PREFERENCE_KEYS,
  parseStoredSwitch,
  type NotificationPreferences,
} from "@/lib/notification-preferences";
import { createStoredChoice } from "./useStoredChoice";

const switches = {
  enabled: createStoredChoice(NOTIFICATION_PREFERENCE_KEYS.enabled, parseStoredSwitch, "true"),
  turnComplete: createStoredChoice(NOTIFICATION_PREFERENCE_KEYS.turnComplete, parseStoredSwitch, "true"),
  needsInput: createStoredChoice(NOTIFICATION_PREFERENCE_KEYS.needsInput, parseStoredSwitch, "true"),
};

export function setNotificationPreference(key: keyof NotificationPreferences, on: boolean): void {
  switches[key].set(on ? "true" : "false");
}

/**
 * The switches as stored, outside a render. An effect of the first render after
 * server rendering sees the server's all-on snapshot; this reads the browser's.
 */
export function getNotificationPreferences(): NotificationPreferences {
  return {
    enabled: switches.enabled.get() === "true",
    turnComplete: switches.turnComplete.get() === "true",
    needsInput: switches.needsInput.get() === "true",
  };
}

/** This browser's notification switches, shared by every component and tab. */
export function useNotificationPreferences(): NotificationPreferences {
  const enabled = switches.enabled.use() === "true";
  const turnComplete = switches.turnComplete.use() === "true";
  const needsInput = switches.needsInput.use() === "true";
  return useMemo(() => ({ enabled, turnComplete, needsInput }), [enabled, turnComplete, needsInput]);
}
