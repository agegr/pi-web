"use client";

import { useEffect, useReducer, useState } from "react";
import { takeHighlightBudget, waitForHighlight } from "@/lib/highlight-queue";
import { loadPrismLanguage, prismLanguageReady } from "@/lib/prism-languages";

/**
 * True once `lang`'s Prism language is registered (lib/prism-languages.ts), or
 * when it needs none. While `enabled`, a highlighter mounting before that loads
 * the language and renders again when it is done; until then it should render
 * its code as plain text.
 */
export function usePrismLanguage(lang: string | undefined, enabled = true): boolean {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const ready = prismLanguageReady(lang);
  useEffect(() => {
    if (ready || !enabled) return;
    let active = true;
    loadPrismLanguage(lang).then(
      () => { if (active) rerender(); },
      () => { /* Stays plain text; the next highlighter to mount retries. */ },
    );
    return () => { active = false; };
  }, [enabled, lang, ready]);
  return ready;
}

/**
 * True once a text of `chars` characters may take `lang`'s colors: at once while its language is
 * loaded and this task has room for it, else in a later idle slice (lib/highlight-queue.ts). While
 * not `enabled` it waits, and its language loads meanwhile.
 */
export function useHighlightTurn(lang: string | undefined, chars: number, enabled = true): boolean {
  const languageReady = usePrismLanguage(lang);
  const [highlighted, setHighlighted] = useState(
    () => enabled && prismLanguageReady(lang) && takeHighlightBudget(chars),
  );
  useEffect(() => {
    if (!enabled || highlighted || !languageReady) return;
    return waitForHighlight(() => setHighlighted(true));
  }, [enabled, highlighted, languageReady]);
  return highlighted;
}
