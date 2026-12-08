import { useIsMobile } from "./useIsMobile";
import { createStoredChoice } from "./useStoredChoice";

export type EnterSendMode = "enter" | "ctrlEnter";

/** The Send key chosen in Settings on this browser, or `unset`: then the device decides. */
export type EnterSendChoice = EnterSendMode | "unset";

export const ENTER_SEND_MODE_STORAGE_KEY = "pi-enter-send-mode";

const choice = createStoredChoice<EnterSendChoice>(
  ENTER_SEND_MODE_STORAGE_KEY,
  (raw) => (raw === "enter" || raw === "ctrlEnter" ? raw : "unset"),
  "unset",
);

/**
 * The send shortcut in effect: the choice made on this browser, else Enter on
 * a desktop keyboard and Ctrl/Cmd+Enter on a phone, whose Enter key is its
 * only way to break a line (the Send button sends there).
 */
export function effectiveEnterSendMode(stored: EnterSendChoice, isMobile: boolean): EnterSendMode {
  if (stored !== "unset") return stored;
  return isMobile ? "ctrlEnter" : "enter";
}

export function setEnterSendMode(next: EnterSendMode): void {
  choice.set(next);
}

/** The send shortcut in effect, which the composer uses and Settings shows as selected. */
export function useEnterSendMode(): EnterSendMode {
  const stored = choice.use();
  const isMobile = useIsMobile();
  return effectiveEnterSendMode(stored, isMobile);
}
