"use client";

import { useEffect, useReducer } from "react";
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
