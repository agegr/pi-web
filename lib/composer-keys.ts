import { cycleListIndex } from "./composer-menus";
import { submitsSlashCommandOnEnter, type SlashCommandPaletteItem } from "./composer-slash-commands";

// What a key pressed in the composer does: the decision alone, made from the key and the
// composer's state; ChatInput's handleKeyDown carries it out. A popup menu takes its keys
// first (argument completions, history, slash commands, @ files, # sessions, in that order),
// then the composer's own: history on ArrowUp in an empty draft, Esc to stop the run, the send
// shortcut. An IME composition never loses its Enter.

/** Enter just after an IME composition ends still belongs to it (Safari sends it after `compositionend`). */
export const COMPOSITION_END_ENTER_GRACE_MS = 100;

export interface ComposerKeyEvent {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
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
  isMobile: boolean;
  enterSendMode: "enter" | "ctrlEnter";
  isStreaming: boolean;
  /** An extension's dialog is open: it hides the menus, which must not take keys then. */
  extensionUiOpen: boolean;
  /** An extension waits on the person: Esc answers it, not the run. */
  extensionUiWaiting: boolean;
  canSteer: boolean;
  canFollowUp: boolean;
  canAbort: boolean;
  /** Asked only on Esc: an argument completion (results shown or a request under way) takes it. */
  argumentCompletionOwnsEscape: () => boolean;
  /** The argument completions shown for the caret where it is now. */
  argumentCompletions: ComposerListMenu;
  history: ComposerListMenu;
  /** The slash menu: open only while there is a slash query. */
  slash: { open: boolean; selected: SlashCommandPaletteItem | undefined };
  at: ComposerListMenu;
  hash: ComposerListMenu;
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
  | { type: "abort" }
  | { type: "switchSession"; direction: "up" | "down" }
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
  const sendShortcut = state.isMobile || state.enterSendMode === "ctrlEnter"
    ? enterKey && (event.ctrlKey || event.metaKey)
    : enterKey;
  // Popup menus and the IME guard take plain Enter in either send mode on a
  // desktop keyboard. Mobile keyboards insert a line break on Enter, so they
  // keep using the send shortcut there.
  const acceptShortcut = state.isMobile ? sendShortcut : enterKey;
  const recentlyComposed = state.now - state.lastCompositionEndAt < COMPOSITION_END_ENTER_GRACE_MS;

  if (acceptShortcut && (isComposing || recentlyComposed)) {
    return recentlyComposed ? { type: "prevent" } : { type: "native" };
  }

  if (key === "Escape" && !isComposing && !state.extensionUiOpen && state.argumentCompletionOwnsEscape()) {
    return { type: "dismissArgumentCompletion" };
  }

  // Alt+↑/↓ 切换会话（docs/agents/client-platform.md）：只在焦点位于输入框时接管。
  // 必须放在菜单分支之前：菜单的方向键匹配只看 event.key 不看修饰键，后插会被菜单吃掉。
  // 只认 Alt——Ctrl/Shift/Meta 的方向键保持原行为（浏览器选文本、历史等）。
  // extensionUiWaiting 与 extensionUiOpen 都要让路：等待中的 web 卡片不计入
  // extensionUiOpen，若这里切走，ChatWindow 重挂载会把等待用户的卡片丢掉，
  // 且事件已被 preventDefault，全局监听的守卫再也拦不住。
  const noMenuOpen = state.argumentCompletions.items.length === 0
    && !state.history.open
    && !state.slash.open
    && !state.at.open
    && !state.hash.open;
  if ((key === "ArrowUp" || key === "ArrowDown")
    && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    && !isComposing && !state.extensionUiOpen && !state.extensionUiWaiting && noMenuOpen) {
    return { type: "switchSession", direction: key === "ArrowUp" ? "up" : "down" };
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

  // The slash menu keeps its keys during a composition too, as it always has.
  if (state.slash.open && !state.extensionUiOpen) {
    const direction = SLASH_ARROWS[key];
    if (direction) return { type: "moveSlash", direction };
    if (key === "Escape") return { type: "closeSlash" };
    const selected = state.slash.selected;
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
    if (key === "ArrowDown") return { type: "selectHash", index: cycleListIndex(hash.index, hash.items.length, 1) };
    if (key === "ArrowUp") return { type: "selectHash", index: cycleListIndex(hash.index, hash.items.length, -1) };
    if (key === "Escape") return { type: "closeHash" };
    if (accepts && hash.items[hash.index]) return { type: "applyHash", index: hash.index };
  }

  if (key === "ArrowUp" && !isComposing && !state.isStreaming && history.items.length > 0 && state.value.trim().length === 0) {
    return { type: "openHistory" };
  }

  // Esc stops the agent when no menu or IME composition is active and no
  // extension UI waits on the person.
  if (key === "Escape" && !isComposing && state.isStreaming && state.canAbort && !state.extensionUiWaiting) {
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
