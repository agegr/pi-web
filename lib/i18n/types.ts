import type { enMessages } from "./messages/en";

/** 内置的可用界面语言。 */
export type Locale = "en" | "zh-CN" | "zh-TW" | "ko" | "ru" | "ar" | "fr" | "ja";

/** A message key: one of the English pack's, which every locale pack has too. */
export type MessageKey = keyof typeof enMessages;

/** 翻译字符串使用的简单插值参数。 */
export type TranslationParams = Record<string, string | number>;

/** A language as its menu row shows it. */
export interface LocaleOption {
  id: Locale;
  label: string;
}

/** 可注册的语言包定义。 */
export interface LocalePlugin {
  /** 语言包唯一标识。 */
  id: string;
  /** 用于语言选择菜单的显示名称。 */
  label: string;
  /** 以稳定 key 索引的翻译消息。 */
  messages: Record<MessageKey, string>;
}

/** A `t()` function: a message key and its interpolation params to the text in the current locale. */
export type Translate = (key: MessageKey, params?: TranslationParams) => string;
