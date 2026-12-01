// react-syntax-highlighter's `Prism` build imports refractor/all, which
// registers every Prism language (about 300) when its module is evaluated:
// ~650 ms of the first render at 4x CPU throttling on every page load, code on
// screen or not. Components use the core-only `PrismLight` instead, and each
// language loads, as a chunk of its own, the first time a highlighter needs it:
// registering all of them on the first fence still took 116 ms at 1x (525 ms at
// 4x), against about 1 ms for one. A language registers the ones it builds on
// (tsx: jsx and typescript) into the same core instance PrismLight renders
// with, so every language and alias works as it did.

import { refractor } from "refractor/core";
import { PRISM_LANGUAGE_ALIASES, PRISM_LANGUAGE_MODULES } from "./prism-language-table";

/** The module that registers `name`, a Prism language or alias; undefined for a name Prism lacks. */
function moduleOf(name: string): string | undefined {
  if (Object.hasOwn(PRISM_LANGUAGE_MODULES, name)) return name;
  if (Object.hasOwn(PRISM_LANGUAGE_ALIASES, name)) return PRISM_LANGUAGE_ALIASES[name];
  return undefined;
}

const loaded = new Set<string>();
const loads = new Map<string, Promise<void>>();

/**
 * True when a highlighter can render `lang` as it will stay: its language is
 * registered, or it is plain text, or a name Prism lacks (shown as text).
 */
export function prismLanguageReady(lang: string | undefined): boolean {
  if (!lang || refractor.registered(lang)) return true;
  const source = moduleOf(lang);
  return source === undefined || loaded.has(source);
}

/** Registers the language `lang` names once; a failed chunk load may be retried. */
export function loadPrismLanguage(lang: string | undefined): Promise<void> {
  if (prismLanguageReady(lang)) return Promise.resolve();
  const source = moduleOf(lang!)!;
  let loading = loads.get(source);
  if (!loading) {
    loading = PRISM_LANGUAGE_MODULES[source]().then(
      ({ default: syntax }) => {
        refractor.register(syntax);
        loaded.add(source);
      },
      (error: unknown) => {
        loads.delete(source);
        throw error;
      },
    );
    loads.set(source, loading);
  }
  return loading;
}
