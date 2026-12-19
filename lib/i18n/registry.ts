import { enLocale } from "./messages/en";
import { zhCNLocale } from "./messages/zh-CN";
import { zhTWLocale } from "./messages/zh-TW";
import { koLocale } from "./messages/ko";
import { ruLocale } from "./messages/ru";
import { arLocale } from "./messages/ar";
import type { Locale, LocalePlugin } from "./types";

const localePlugins: LocalePlugin[] = [enLocale, zhCNLocale, zhTWLocale, koLocale, ruLocale, arLocale];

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

/**
 * 将浏览器语言列表解析为 Pi Web 内置语言。
 * @param languages 浏览器按优先级排列的语言列表
 * @returns 匹配的内置语言，无法匹配时返回英语
 */
export function resolveBrowserLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const normalized = language.toLowerCase();
    if (normalized === "en" || normalized.startsWith("en-")) return "en";
    if (normalized === "zh" || normalized === "zh-cn" || normalized.startsWith("zh-cn-")
      || normalized === "zh-sg" || normalized.startsWith("zh-sg-")
      || normalized === "zh-hans" || normalized.startsWith("zh-hans-")) return "zh-CN";
    if (normalized === "zh-tw" || normalized.startsWith("zh-tw-")
      || normalized === "zh-hk" || normalized.startsWith("zh-hk-")
      || normalized === "zh-mo" || normalized.startsWith("zh-mo-")
      || normalized === "zh-hant" || normalized.startsWith("zh-hant-")) return "zh-TW";
    if (normalized.startsWith("zh-")) return "zh-CN";
    if (normalized === "ko" || normalized.startsWith("ko-")) return "ko";
    if (normalized === "ru" || normalized.startsWith("ru-")) return "ru";
    if (normalized === "ar" || normalized.startsWith("ar-")) return "ar";
  }
  return "en";
}
