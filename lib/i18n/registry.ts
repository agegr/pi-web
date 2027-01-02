import { enLocale } from "./messages/en";
import { zhCNLocale } from "./messages/zh-CN";
import { zhTWLocale } from "./messages/zh-TW";
import { koLocale } from "./messages/ko";
import { ruLocale } from "./messages/ru";
import { arLocale } from "./messages/ar";
import { frLocale } from "./messages/fr";
import { jaLocale } from "./messages/ja";
import type { LocalePlugin } from "./types";

export { resolveBrowserLocale } from "./locales";

/** Every pack at once: for the server and the tests. The browser loads one (./locales). */
const localePlugins: LocalePlugin[] = [enLocale, zhCNLocale, zhTWLocale, koLocale, ruLocale, arLocale, frLocale, jaLocale];

/**
 * 根据标识获取已注册的语言包。
 * @param id 要查询的语言标识
 * @returns 已注册的语言包，不存在时返回 undefined
 */
export function getLocalePlugin(id: string): LocalePlugin | undefined {
  return localePlugins.find((plugin) => plugin.id === id);
}

/** 获取当前已注册语言的稳定顺序列表。 */
export function getSupportedLocales(): string[] {
  return localePlugins.map((plugin) => plugin.id);
}
