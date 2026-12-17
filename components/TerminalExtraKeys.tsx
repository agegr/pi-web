"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  NO_TERMINAL_MODIFIERS,
  TERMINAL_EXTRA_KEY_ROWS,
  TERMINAL_REPEATING_KEYS,
  type TerminalExtraKey,
  type TerminalModifier,
  type TerminalModifiers,
} from "@/lib/terminal-extra-keys";

const KEY_LABELS: Record<TerminalExtraKey | TerminalModifier, string> = {
  Escape: "ESC", "/": "/", "-": "-", Home: "HOME", ArrowUp: "↑", End: "END", PageUp: "PGUP",
  Tab: "TAB", ctrl: "CTRL", alt: "ALT", ArrowLeft: "↓", ArrowDown: "↓", ArrowRight: "↑", PageDown: "PGDN",
  Enter: "ENTER",
};

const KEY_NAMES: Partial<Record<TerminalExtraKey, string>> = {
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", PageUp: "Page Up", PageDown: "Page Down",
};

const REPEAT_DELAY_MS = 400;
const REPEAT_INTERVAL_MS = 50;

function isPortrait(): boolean {
  const type = window.screen.orientation?.type;
  if (type) return type.startsWith("portrait");
  const angle = (window as { orientation?: number }).orientation;
  if (typeof angle === "number") return angle % 180 === 0;
  return window.innerHeight >= window.innerWidth;
}

function subscribeTouchPortrait(callback: () => void): () => void {
  const coarse = window.matchMedia("(pointer: coarse)");
  coarse.addEventListener("change", callback);
  window.screen.orientation?.addEventListener("change", callback);
  window.addEventListener("orientationchange", callback);
  window.addEventListener("resize", callback);
  return () => {
    coarse.removeEventListener("change", callback);
    window.screen.orientation?.removeEventListener("change", callback);
    window.removeEventListener("orientationchange", callback);
    window.removeEventListener("resize", callback);
  };
}

const getTouchPortrait = () => window.matchMedia("(pointer: coarse)").matches && isPortrait();

export function useTerminalExtraKeysVisible(): boolean {
  return useSyncExternalStore(subscribeTouchPortrait, getTouchPortrait, () => false);
}

/**
 * CTRL and ALT are one-shot: the next extra key or typed character takes them
 * (`consumeModifiers()`) and clears them. The ref lets input handlers registered
 * once read the current state.
 */
export function useTerminalModifiers() {
  const [modifiers, setModifiers] = useState<TerminalModifiers>(NO_TERMINAL_MODIFIERS);
  const modifiersRef = useRef(modifiers);
  const consumeModifiers = useCallback(() => {
    const current = modifiersRef.current;
    if (current.ctrl || current.alt) {
      modifiersRef.current = NO_TERMINAL_MODIFIERS;
      setModifiers(NO_TERMINAL_MODIFIERS);
    }
    return current;
  }, []);
  const toggleModifier = useCallback((modifier: TerminalModifier) => {
    const next = { ...modifiersRef.current, [modifier]: !modifiersRef.current[modifier] };
    modifiersRef.current = next;
    setModifiers(next);
  }, []);
  return { modifiers, consumeModifiers, toggleModifier };
}

interface Props {
  modifiers: TerminalModifiers;
  onKey: (key: TerminalExtraKey) => void;
  onToggleModifier: (modifier: TerminalModifier) => void;
  /** Adds a Paste key, two rows tall at the end. Called from a click: reading the clipboard needs one. */
  onPaste?: () => void;
  /**
   * Adds an Enter key, two rows tall at the end, for an extension's panel: its keys are not
   * the soft keyboard's, which stays closed while they navigate, so it has no Enter to confirm.
   */
  enterKey?: boolean;
}

export function TerminalExtraKeys({ modifiers, onKey, onToggleModifier, onPaste, enterKey }: Props) {
  const { t } = useI18n();
  const repeatTimer = useRef<number | null>(null);

  const stopRepeat = () => {
    if (repeatTimer.current !== null) window.clearTimeout(repeatTimer.current);
    repeatTimer.current = null;
  };
  useEffect(() => stopRepeat, []);

  const press = (event: PointerEvent<HTMLButtonElement>, key: TerminalExtraKey | TerminalModifier) => {
    event.preventDefault();
    if (event.button !== 0) return;
    stopRepeat();
    if (key === "ctrl" || key === "alt") {
      onToggleModifier(key);
      return;
    }
    onKey(key);
    if (!TERMINAL_REPEATING_KEYS.has(key)) return;
    const repeat = () => {
      onKey(key);
      repeatTimer.current = window.setTimeout(repeat, REPEAT_INTERVAL_MS);
    };
    repeatTimer.current = window.setTimeout(repeat, REPEAT_DELAY_MS);
  };

  return (
    <div className={onPaste || enterKey ? "terminal-extra-keys has-wide-key" : "terminal-extra-keys"} role="toolbar" aria-label={t("terminal.extraKeys")}>
      {TERMINAL_EXTRA_KEY_ROWS.flat().map((key) => {
        const modifier = key === "ctrl" || key === "alt";
        return (
          <button
            key={key}
            type="button"
            tabIndex={-1}
            className={modifier && modifiers[key] ? "is-active" : undefined}
            aria-pressed={modifier ? modifiers[key] : undefined}
            aria-label={modifier ? undefined : KEY_NAMES[key]}
            onPointerDown={(event) => press(event, key)}
            onPointerUp={stopRepeat}
            onPointerCancel={stopRepeat}
            onPointerLeave={stopRepeat}
            onMouseDown={(event) => event.preventDefault()}
            onContextMenu={(event) => event.preventDefault()}
          >
            {key === "ArrowLeft" || key === "ArrowRight" ? <span className="is-rotated">{KEY_LABELS[key]}</span> : KEY_LABELS[key]}
          </button>
        );
      })}
      {enterKey && (
        <button
          type="button"
          tabIndex={-1}
          className="terminal-extra-keys-wide"
          onPointerDown={(event) => press(event, "Enter")}
          onPointerUp={stopRepeat}
          onPointerCancel={stopRepeat}
          onPointerLeave={stopRepeat}
          onMouseDown={(event) => event.preventDefault()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {KEY_LABELS.Enter}
        </button>
      )}
      {onPaste && (
        <button
          type="button"
          tabIndex={-1}
          className="terminal-extra-keys-wide"
          aria-label={t("terminal.paste")}
          // Keeps the focus, and with it the keyboard, in the terminal, as the other keys do.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onContextMenu={(event) => event.preventDefault()}
          onClick={onPaste}
        >
          PASTE
        </button>
      )}
    </div>
  );
}
