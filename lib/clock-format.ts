import type { Locale } from "./i18n/types";

// `toLocaleTimeString()` with options builds a new Intl.DateTimeFormat on every call, by far the
// largest part of formatting a time (about 0.05 ms, and a page of a transcript shows hundreds).

const SHAPES = {
  time: { hour: "2-digit", minute: "2-digit" },
  seconds: { hour: "2-digit", minute: "2-digit", second: "2-digit" },
  day: { month: "short", day: "numeric" },
  year: { month: "short", day: "numeric", year: "numeric" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
type Shape = keyof typeof SHAPES;

/** The browser's own time format: its regional language and its 12 or 24 hour clock. */
export type BrowserClock = Pick<Intl.ResolvedDateTimeFormatOptions, "locale" | "hourCycle">;

let browserClock: BrowserClock | null = null;
let formats = new Map<string, Intl.DateTimeFormat>();
let offset: number | null = null;

function ownClock(): BrowserClock {
  return browserClock ??= new Intl.DateTimeFormat([], { hour: "2-digit" }).resolvedOptions();
}

/** Built once per language, clock and shape; built again once the time zone has moved. */
function format(shape: Shape, language: string, hourCycle: BrowserClock["hourCycle"], date: Date, now: Date): string {
  if (now.getTimezoneOffset() !== offset) {
    offset = now.getTimezoneOffset();
    formats = new Map();
  }
  const options = SHAPES[shape];
  const time = "hour" in options;
  const key = `${shape} ${language} ${time ? hourCycle ?? "" : ""}`;
  let known = formats.get(key);
  if (!known) formats.set(key, known = new Intl.DateTimeFormat(language, time ? { ...options, hourCycle } : options));
  return known.format(date);
}

/**
 * When a message or a step was: a time of today as the time alone, one of another day with its
 * date, of another year with the year too. In the app's language, as the text around it, but on
 * the browser's 12 or 24 hour clock, and in the browser's own regional form (en-GB) where that is
 * the same language. `dated` keeps the date on a time of today.
 */
export function formatClock(
  ms: number,
  locale: Locale,
  { seconds = false, dated = false, now = new Date(), browser = ownClock() }: { seconds?: boolean; dated?: boolean; now?: Date; browser?: BrowserClock } = {},
): string {
  const date = new Date(ms);
  const language = browser.locale.split("-")[0] === locale.split("-")[0] ? browser.locale : locale;
  const time = format(seconds ? "seconds" : "time", language, browser.hourCycle, date, now);
  const sameYear = date.getFullYear() === now.getFullYear();
  if (!dated && sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) return time;
  return `${format(sameYear ? "day" : "year", language, browser.hourCycle, date, now)} ${time}`;
}
