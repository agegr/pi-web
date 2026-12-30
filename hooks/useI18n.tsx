"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { isLocale, loadLocale, localeOptions, resolveBrowserLocale } from "@/lib/i18n/locales";
import { enLocale } from "@/lib/i18n/messages/en";
import { translateMessage } from "@/lib/i18n/format";
import type { Locale, LocaleOption, LocalePlugin, Translate, TranslationParams } from "@/lib/i18n/types";

const LOCALE_STORAGE_KEY = "pi-locale";
/** How long `waitForLocale` holds the page back for its pack before it shows in English. */
const LOCALE_WAIT_MS = 3_000;

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: Translate;
  supportedLocales: readonly LocaleOption[];
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readInitialLocale(): Locale {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // 隐私模式或存储不可用时继续使用浏览器语言。
  }
  return resolveBrowserLocale(window.navigator.languages.length ? window.navigator.languages : [window.navigator.language]);
}

// The reader's pack is asked for with the page's scripts, not once the page has hydrated:
// `showLocale()` takes the same load, or asks again after a failed one.
if (typeof window !== "undefined") {
  const initial = readInitialLocale();
  if (initial !== "en") loadLocale(initial).catch(() => {});
}

/**
 * 提供 Pi Web 的界面语言状态和翻译能力。
 *
 * The page comes with English; another language's pack is fetched when it is the reader's. The
 * locale changes together with its messages, so no text is ever half translated.
 * @param props.children React 子节点
 * @param props.waitForLocale Render nothing until the reader's language is there, instead of
 *   English first. For a page the server sends empty anyway.
 * @returns 包含语言上下文的 React 节点
 */
export function I18nProvider({ children, waitForLocale = false }: { children: React.ReactNode; waitForLocale?: boolean }) {
  const [pack, setPack] = useState<LocalePlugin>(enLocale);
  const [ready, setReady] = useState(!waitForLocale);
  // The language asked for last: a slower pack that arrives after another choice is dropped.
  const wantedRef = useRef<Locale>("en");

  const showLocale = useCallback(async (next: Locale) => {
    wantedRef.current = next;
    try {
      const loaded = await loadLocale(next);
      if (wantedRef.current !== next) return;
      setPack(loaded);
      document.documentElement.lang = next;
    } catch {
      // The chunk could not be fetched (offline, or a server updated since): the text stays as it is.
    }
  }, []);

  useEffect(() => {
    const initial = readInitialLocale();
    document.documentElement.lang = "en";
    if (initial === "en") {
      setReady(true);
      return;
    }
    const timer = setTimeout(() => setReady(true), LOCALE_WAIT_MS);
    void showLocale(initial).then(() => {
      clearTimeout(timer);
      setReady(true);
    });
    return () => clearTimeout(timer);
  }, [showLocale]);

  const setLocale = useCallback((next: Locale) => {
    void showLocale(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // 存储失败不影响当前页面内的语言切换。
    }
  }, [showLocale]);

  const value = useMemo<I18nContextValue>(() => {
    const locale = pack.id as Locale;
    const messages = { en: enLocale.messages, [locale]: pack.messages };
    return {
      locale,
      setLocale,
      t: (key: string, params?: TranslationParams) => translateMessage(locale, key, messages, params),
      supportedLocales: localeOptions,
    };
  }, [pack, setLocale]);

  return <I18nContext.Provider value={value}>{ready ? children : null}</I18nContext.Provider>;
}
/**
 * 获取当前组件树中的国际化能力。
 * @returns 当前 locale、翻译函数、语言切换函数和支持的语言列表
 * @throws 当组件不在 I18nProvider 内时抛出异常
 */
export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) throw new Error("useI18n must be used inside I18nProvider");
  return context;
}
