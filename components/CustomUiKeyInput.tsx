"use client";

import { useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import { asBracketedPaste, toTerminalKeyData } from "@/lib/terminal-input";

/**
 * The hidden field a custom UI reads its keys from: each key, typed text, IME commit or paste
 * goes to the component as terminal input, as pi's TUI hands it over. A `TEXTAREA`, so the
 * global Esc leaves its keys alone.
 */
export function CustomUiKeyInput({
  ref,
  onData,
  onFocusChange,
}: {
  ref: React.Ref<HTMLTextAreaElement>;
  /** Terminal input for the component: a key, typed text, an IME commit or a bracketed paste. */
  onData: (data: string) => void;
  onFocusChange?: (focused: boolean) => void;
}) {
  const { t } = useI18n();
  const composingRef = useRef(false);
  return (
    <textarea
      ref={ref}
      aria-label={t("chat.extensionInput")}
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      onKeyDown={(event) => {
        if (composingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        const data = toTerminalKeyData(event);
        if (!data) return;
        event.preventDefault();
        event.stopPropagation();
        onData(data);
      }}
      onInput={(event) => {
        if (composingRef.current || event.nativeEvent.isComposing) return;
        const text = event.currentTarget.value;
        event.currentTarget.value = "";
        if (text) onData(text);
      }}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={(event) => {
        composingRef.current = false;
        const input = event.currentTarget;
        queueMicrotask(() => {
          const text = input.value;
          input.value = "";
          if (text) onData(text);
        });
      }}
      onFocus={() => onFocusChange?.(true)}
      onBlur={() => onFocusChange?.(false)}
      onPaste={(event) => {
        event.preventDefault();
        const text = event.clipboardData.getData("text");
        if (text) onData(asBracketedPaste(text));
      }}
      style={{
        position: "absolute",
        width: 1,
        height: 1,
        padding: 0,
        border: 0,
        opacity: 0,
        pointerEvents: "none",
      }}
    />
  );
}
