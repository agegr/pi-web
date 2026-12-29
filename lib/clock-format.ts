// `toLocaleTimeString()` with options builds a new Intl.DateTimeFormat on every call, by far the
// largest part of formatting a time (about 0.05 ms, and a page of a transcript shows hundreds).

const TIME = { hour: "2-digit", minute: "2-digit" } as const;
const TIME_WITH_SECONDS = { ...TIME, second: "2-digit" } as const;
const DAY = { month: "short", day: "numeric" } as const;
const DAY_WITH_YEAR = { ...DAY, year: "numeric" } as const;

let formats = new Map<object, Intl.DateTimeFormat>();
let offset: number | null = null;

/** The browser's own language, as with `[]`; built again once the time zone has moved. */
function format(options: Intl.DateTimeFormatOptions, date: Date, now: Date): string {
  if (now.getTimezoneOffset() !== offset) {
    offset = now.getTimezoneOffset();
    formats = new Map();
  }
  let known = formats.get(options);
  if (!known) formats.set(options, known = new Intl.DateTimeFormat([], options));
  return known.format(date);
}

/** A time of today as the time alone, one of another day with its date, of another year with the year too. */
export function formatClock(ms: number, { seconds = false, now = new Date() }: { seconds?: boolean; now?: Date } = {}): string {
  const date = new Date(ms);
  const time = format(seconds ? TIME_WITH_SECONDS : TIME, date, now);
  const sameYear = date.getFullYear() === now.getFullYear();
  if (sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) return time;
  return `${format(sameYear ? DAY : DAY_WITH_YEAR, date, now)} ${time}`;
}
