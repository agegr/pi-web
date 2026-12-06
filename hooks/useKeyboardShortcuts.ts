"use client";

import { useEffect } from "react";

// ---------------------------------------------------------------------------
// Module-level registry — ChatWindow registers the abort handler here so that
// the global Esc listener in AppShell can call it without prop-drilling.
// ---------------------------------------------------------------------------
let globalAbortHandler: (() => void) | null = null;

/**
 * Register (or clear) the abort handler for the global Esc shortcut.
 * Call this from ChatWindow whenever agentRunning or handleAbort changes.
 */
export function registerAbortHandler(handler: (() => void) | null): void {
  globalAbortHandler = handler;
}

// ---------------------------------------------------------------------------
// Module-level guard — ChatWindow registers whether an extension's dialog or
// custom UI is open, so the global Alt+arrow switch can stand down while a
// piece of extension UI waits on the person (switching would remount the
// chat and drop that UI).
// ---------------------------------------------------------------------------
let globalSwitchGuard: (() => boolean) | null = null;

/** Register (or clear) the "extension UI open" guard for the switch shortcut. */
export function registerSwitchGuard(guard: (() => boolean) | null): void {
  globalSwitchGuard = guard;
}

/**
 * The global Esc shortcut: stops the running agent, unless the key belongs to
 * something else. Typed into a textarea or input, it is that field's (ChatInput
 * has its own Esc logic). Marked handled already (`defaultPrevented`), it was
 * something nearer's: Settings, a menu or a viewer that closed on it. Those
 * listen on `document` or below and run before this one on `window`, and
 * closing them must not stop a run as well. Returns whether it stopped the
 * agent.
 */
export function handleGlobalEscape(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || !globalAbortHandler) return false;

  const tag = (event.target as HTMLElement | null)?.tagName;
  // Let textarea/input handle Esc internally (ChatInput menus / stop).
  if (tag === "TEXTAREA" || tag === "INPUT") return false;

  event.preventDefault();
  globalAbortHandler();
  return true;
}

/**
 * Whether a keydown is the Ctrl+Alt+N "new session" shortcut.
 *
 * The letter decides (`event.key`), so the shortcut follows the layout. Two
 * platforms bend that:
 * - macOS treats Option as a character-input modifier: `Option+N` is a dead
 *   key (`˜`) in the U.S., ABC and British layouts, and Chrome reports
 *   `key === "Dead"` with `ctrlKey`/`altKey` intact (#1335). A dead key types
 *   nothing yet, so the physical key (`code === "KeyN"`) decides there.
 * - Windows reports AltGr as Ctrl+Alt. When the combination types a character
 *   (Polish AltGr+N is `ń`), that `key` is the user's text: matching `code`
 *   alone would swallow it and open a session instead.
 */
export function isNewSessionShortcut(event: {
  key: string;
  code?: string | null;
  ctrlKey: boolean;
  altKey: boolean;
}): boolean {
  if (!event.ctrlKey || !event.altKey) return false;
  if (event.key.toLowerCase() === "n") return true;
  return event.key === "Dead" && event.code === "KeyN";
}

/**
 * Whether a keydown is the Alt+ArrowUp/ArrowDown session-switch shortcut.
 * Only Alt alone: Ctrl/Shift/Meta variants keep their native meanings (text
 * selection, word jumps); the composer's own branch (composer-keys.ts) has
 * the same shape, so a switch never double-fires across the two listeners.
 */
export function isSwitchSessionShortcut(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): boolean {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return event.key === "ArrowUp" || event.key === "ArrowDown";
}

/**
 * The global Alt+arrow switch: works wherever the focus is not a text field.
 * Order matters:
 * 1. `defaultPrevented` — the composer (or anything nearer) already handled
 *    it, including the composer's own menu-first Alt behavior.
 * 2. Text fields (input/textarea/contentEditable) keep their keys: the file
 *    editor, search fields, and the terminal's hidden textarea (xterm feeds
 *    Alt+arrows to the shell) are none of the switch's business.
 * 3. The extension-UI guard stands down while a dialog or waiting card is
 *    open, since switching remounts the chat and would drop that UI.
 * Returns whether the switch fired.
 */
export function handleGlobalSwitchSession(
  event: {
    key: string;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    target: EventTarget | null;
    defaultPrevented: boolean;
    preventDefault(): void;
  },
  onSwitch: ((direction: "up" | "down") => void) | undefined,
): boolean {
  if (!onSwitch || event.defaultPrevented) return false;
  if (!isSwitchSessionShortcut(event)) return false;
  const target = event.target as HTMLElement | null;
  if (target?.tagName === "TEXTAREA" || target?.tagName === "INPUT" || target?.isContentEditable) return false;
  if (globalSwitchGuard?.()) return false;
  event.preventDefault();
  onSwitch(event.key === "ArrowUp" ? "up" : "down");
  return true;
}

// ---------------------------------------------------------------------------
// Hook: global keyboard shortcuts
// ---------------------------------------------------------------------------

interface UseGlobalKeyboardShortcutsOptions {
  /** Called when Ctrl+Alt+N is pressed. Receives current cwd. */
  onNewSession?: (cwd: string) => void;
  /** Called on Alt+ArrowUp/Down outside text fields: switch to the previous/next session. */
  onSwitchSession?: (direction: "up" | "down") => void;
  /** The currently selected project directory (sidebar cwd). */
  activeCwd?: string | null;
}

/**
 * Register global keyboard shortcuts for the application.
 *
 * Shortcuts handled here:
 *   Esc          – stop the running agent (via module-level abort handler)
 *   Ctrl+Alt+N   – create a new session in the active project directory
 *                  (see `isNewSessionShortcut()` for macOS and AltGr)
 *   Alt+↑/↓      – switch to the previous/next session (see
 *                  `handleGlobalSwitchSession()` for what it leaves alone)
 *
 * Note: Esc inside <textarea> or <input> is deliberately NOT handled here.
 * ChatInput manages its own Esc logic (closing slash / @ file menus, stopping
 * the agent when no menu is open) because it needs intimate knowledge of menu
 * state that is local to that component. Nor is an Esc something nearer
 * already handled (see `handleGlobalEscape()`).
 */
export function useGlobalKeyboardShortcuts(
  options: UseGlobalKeyboardShortcutsOptions,
): void {
  const { onNewSession, onSwitchSession, activeCwd } = options;

  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      // ---- Esc: stop agent ----
      if (e.key === "Escape") {
        handleGlobalEscape(e);
        return;
      }

      // ---- Alt+ArrowUp/Down: switch session ----
      if (handleGlobalSwitchSession(e, onSwitchSession)) return;

      // ---- Ctrl+Alt+N: new session ----
      if (isNewSessionShortcut(e)) {
        if (!activeCwd || !onNewSession) return;
        e.preventDefault();
        onNewSession(activeCwd);
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [activeCwd, onNewSession, onSwitchSession]);
}
