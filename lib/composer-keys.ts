import { cycleListIndex } from "./composer-menus";
import { submitsSlashCommandOnEnter, type SlashCommandPaletteItem } from "./composer-slash-commands";

// What a key pressed in the composer does: the decision alone, made from the key and the
// composer's state; ChatInput's handleKeyDown carries it out. A popup menu takes its keys
// first (argument completions, history, slash commands, @ files, # sessions, in that order),
// then the composer's own: PageUp and PageDown scroll the transcript, history on ArrowUp in an
// empty draft, Esc to stop the run, the send shortcut. An IME composition never loses its Enter.

/** Enter just after an IME composition ends still belongs to it (Safari sends it after `compositionend`). */
export const COMPOSITION_END_ENTER_GRACE_MS = 100;

export interface ComposerKeyEvent {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** The key that stops the run: Esc, or what pi's `app.interrupt` names (`isInterruptKey()`). */
  isInterrupt: boolean;
  /** An IME composition is under way (the event's own flag, its keyCode 229, or the composer's). */
  isComposing: boolean;
}

/** A list menu: whether it shows, its selected row, and its rows (a row is picked only if present). */
export interface ComposerListMenu {
  open: boolean;
  index: number;
  items: readonly unknown[];
}

export interface ComposerKeyState {
  now: number;
  lastCompositionEndAt: number;
  /** A phone keyboard: its Enter breaks lines, so menus take only the send shortcut. */
  isMobile: boolean;
  /** The send shortcut in effect (`useEnterSendMode`: a phone without a choice uses Ctrl/Cmd+Enter). */
  enterSendMode: "enter" | "ctrlEnter";
  isStreaming: boolean;
  /** An extension's dialog is open: it hides the menus, which must not take keys then. */
  extensionUiOpen: boolean;
  /** An extension waits on the person: Esc answers it, not the run. */
  extensionUiWaiting: boolean;
  canSteer: boolean;
  canFollowUp: boolean;
  canAbort: boolean;
  /** A transcript shows above the composer. */
  canScrollTranscript: boolean;
  /** Asked only on a page key: a draft taller than its box scrolls by it itself. */
  draftScrolls: () => boolean;
  /** Asked only on Esc: an argument completion (results shown or a request under way) takes it. */
  argumentCompletionOwnsEscape: () => boolean;
  /** The argument completions shown for the caret where it is now. */
  argumentCompletions: ComposerListMenu;
  history: ComposerListMenu;
  /** The slash menu: open only while there is a slash query. */
  slash: { open: boolean; selected: SlashCommandPaletteItem | undefined };
  at: ComposerListMenu;
  hash: ComposerListMenu;
  /** An extension's suggested next message shows in the empty draft. */
  suggestionShown: boolean;
  /** The draft, for an exact slash command's one-Enter send and the empty-draft history key. */
  value: string;
}

export type SlashDirection = "up" | "down" | "left" | "right";

export type ComposerKeyAction =
  /** Not the composer's: the textarea does what it does (a newline, a caret move). */
  | { type: "native" }
  /** Swallowed: Enter just after a composition ended. */
  | { type: "prevent" }
  | { type: "dismissArgumentCompletion" }
  | { type: "selectArgumentCompletion"; index: number }
  | { type: "applyArgumentCompletion"; index: number }
  | { type: "selectHistory"; index: number }
  | { type: "closeHistory" }
  | { type: "applyHistory"; index: number }
  | { type: "openHistory" }
  | { type: "moveSlash"; direction: SlashDirection }
  | { type: "closeSlash" }
  | { type: "applySlash" }
  /** An exact command the send shortcut submits as it is: the menu closes and the draft sends. */
  | { type: "sendSlash" }
  | { type: "selectAt"; index: number }
  | { type: "closeAt" }
  | { type: "applyAt"; index: number }
  | { type: "selectHash"; index: number }
  | { type: "closeHash" }
  | { type: "applyHash"; index: number }
  /** A page of the transcript, as pi's fullscreen TUI does while its editor has the keys (#2351). */
  | { type: "scrollTranscript"; direction: "up" | "down" }
  /** Tab or the right arrow takes the suggested next message, Esc dismisses it. */
  | { type: "acceptSuggestion" }
  | { type: "dismissSuggestion" }
  | { type: "abort" }
  | { type: "send" }
  | { type: "queue"; mode: "steer" | "followup" };

const SLASH_ARROWS: Readonly<Record<string, SlashDirection>> = {
  ArrowDown: "down",
  ArrowUp: "up",
  ArrowRight: "right",
  ArrowLeft: "left",
};

export function composerKeyAction(event: ComposerKeyEvent, state: ComposerKeyState): ComposerKeyAction {
  const { key, isComposing } = event;
  const enterKey = key === "Enter" && !event.shiftKey;
  const sendShortcut = state.enterSendMode === "ctrlEnter"
    ? enterKey && (event.ctrlKey || event.metaKey)
    : enterKey;
  // Popup menus and the IME guard take plain Enter in either send mode on a
  // desktop keyboard. On a phone they take the send shortcut: plain Enter
  // breaks the line there unless Enter is the one that sends.
  const acceptShortcut = state.isMobile ? sendShortcut : enterKey;
  const recentlyComposed = state.now - state.lastCompositionEndAt < COMPOSITION_END_ENTER_GRACE_MS;

  if (acceptShortcut && (isComposing || recentlyComposed)) {
    return recentlyComposed ? { type: "prevent" } : { type: "native" };
  }

  if (key === "Escape" && !isComposing && !state.extensionUiOpen && state.argumentCompletionOwnsEscape()) {
    return { type: "dismissArgumentCompletion" };
  }

  const menusTakeKeys = !state.extensionUiOpen && !isComposing;
  const accepts = key === "Tab" || acceptShortcut;

  const argument = state.argumentCompletions;
  if (argument.items.length > 0 && menusTakeKeys) {
    if (key === "ArrowDown" || key === "ArrowUp") {
      const delta = key === "ArrowDown" ? 1 : -1;
      const count = argument.items.length;
      return { type: "selectArgumentCompletion", index: (argument.index + delta + count) % count };
    }
    if (accepts && argument.items[argument.index]) {
      return { type: "applyArgumentCompletion", index: argument.index };
    }
  }

  const { history } = state;
  if (history.open && menusTakeKeys) {
    if (key === "ArrowDown") {
      return { type: "selectHistory", index: Math.min(Math.max(0, history.items.length - 1), history.index + 1) };
    }
    if (key === "ArrowUp") return { type: "selectHistory", index: Math.max(0, history.index - 1) };
    if (key === "Escape") return { type: "closeHistory" };
    if (accepts && history.items[history.index]) return { type: "applyHistory", index: history.index };
  }

  // A loading menu can be dismissed, but cannot navigate until it has rows.
  if (state.slash.open && menusTakeKeys) {
    const selected = state.slash.selected;
    const direction = SLASH_ARROWS[key];
    if (direction && selected) return { type: "moveSlash", direction };
    if (key === "Escape") return { type: "closeSlash" };
    if (key === "Tab" && selected) return { type: "applySlash" };
    if (acceptShortcut && selected) {
      return sendShortcut && submitsSlashCommandOnEnter(state.value, selected, state.isStreaming)
        ? { type: "sendSlash" }
        : { type: "applySlash" };
    }
  }

  // The @ file menu and the # session menu skip a composition, so IME candidate
  // navigation (arrows, Enter, Tab) is never taken from it.
  const { at } = state;
  if (at.open && menusTakeKeys) {
    if (key === "ArrowDown") return { type: "selectAt", index: cycleListIndex(at.index, at.items.length, 1) };
    if (key === "ArrowUp") return { type: "selectAt", index: cycleListIndex(at.index, at.items.length, -1) };
    if (key === "Escape") return { type: "closeAt" };
    if (accepts && at.items[at.index]) return { type: "applyAt", index: at.index };
  }

  const { hash } = state;
  if (hash.open && menusTakeKeys) {
    if (key === "Escape") return { type: "closeHash" };
    if (hash.items[hash.index]) {
      if (key === "ArrowDown") return { type: "selectHash", index: cycleListIndex(hash.index, hash.items.length, 1) };
      if (key === "ArrowUp") return { type: "selectHash", index: cycleListIndex(hash.index, hash.items.length, -1) };
      if (accepts) return { type: "applyHash", index: hash.index };
    }
  }

  if ((key === "PageUp" || key === "PageDown") && !isComposing && state.canScrollTranscript) {
    const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
    const menuOpen = !state.extensionUiOpen
      && (argument.items.length > 0 || history.open || state.slash.open || at.open || hash.open);
    if (modified || menuOpen || state.draftScrolls()) return { type: "native" };
    return { type: "scrollTranscript", direction: key === "PageUp" ? "up" : "down" };
  }

  if (key === "ArrowUp" && !isComposing && !state.isStreaming && history.items.length > 0 && state.value.trim().length === 0) {
    return { type: "openHistory" };
  }

  if (state.suggestionShown && !isComposing && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
    if (key === "Tab" || key === "ArrowRight") return { type: "acceptSuggestion" };
    if (key === "Escape") return { type: "dismissSuggestion" };
  }

  // Esc stops the agent when no menu or IME composition is active and no
  // extension UI waits on the person.
  if (event.isInterrupt && !isComposing && state.isStreaming && state.canAbort && !state.extensionUiWaiting) {
    return { type: "abort" };
  }

  if (sendShortcut) {
    if (state.isStreaming && (state.canSteer || state.canFollowUp)) {
      return { type: "queue", mode: (event.altKey && state.canFollowUp) || !state.canSteer ? "followup" : "steer" };
    }
    return { type: "send" };
  }
  return { type: "native" };
}
