import assert from "node:assert/strict";
import test from "node:test";

import {
  formatClockTime,
  formatRelativeTime,
  formatShortRelativeTime,
  formatUpdatedTime,
  interpolateMessage,
  translateMessage,
} from "./format.ts";

test("interpolates string and numeric parameters", () => {
  assert.equal(interpolateMessage("Hello, {name} ({count})", { name: "Pi", count: 2 }), "Hello, Pi (2)");
});

test("falls back to English and returns the key when both are missing", () => {
  assert.equal(translateMessage("zh-CN", "common.ok", { en: { "common.ok": "OK" }, "zh-CN": {} }), "OK");
  assert.equal(translateMessage("zh-CN", "missing.key", { en: {}, "zh-CN": {} }), "missing.key");
});

test("formats relative time using the selected locale", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(formatRelativeTime(new Date("not a date"), "en", now), "");
  assert.equal(formatRelativeTime(new Date("2026-01-01T00:05:00.000Z"), "en", now), "in 5 minutes");
  assert.equal(formatRelativeTime(new Date("2025-12-31T23:00:00.000Z"), "zh-CN", now), "1小时前");
  assert.equal(formatRelativeTime(new Date("2025-12-31T23:00:00.000Z"), "zh-TW", now), "1 小時前");
});

test("a message's time is in the app's language, on the browser's clock", () => {
  const now = new Date(2026, 8, 22, 21, 18, 0);
  const today = new Date(2026, 8, 22, 14, 5, 7).getTime();
  const earlier = new Date(2026, 8, 19, 14, 5, 7).getTime();
  const american = { locale: "en-US", hourCycle: "h12" };
  const german = { locale: "de-DE", hourCycle: "h23" };
  assert.match(formatClockTime(today, "en", { now, browser: american }), /^02:05\sPM$/);
  assert.match(formatClockTime(earlier, "en", { now, browser: american }), /^Sep 19 02:05\sPM$/);
  assert.equal(formatClockTime(earlier, "zh-CN", { now, browser: american }), "9\u670819\u65e5 \u4e0b\u534802:05");
  // No German in the app: English words, and still a 24 hour clock.
  assert.equal(formatClockTime(earlier, "en", { now, browser: german }), "Sep 19 14:05");
  assert.equal(formatClockTime(today, "en", { now, browser: german, seconds: true }), "14:05:07");
  // The same language keeps its regional form.
  assert.match(formatClockTime(earlier, "en", { now, browser: { locale: "en-GB", hourCycle: "h23" } }), /^19 Sept? 14:05$/);
  assert.match(formatClockTime(earlier, "en", { now: new Date(2027, 0, 1), browser: american }), /^Sep 19, 2026 /);
});

test("shows a clock time today and a relative day for earlier updates", () => {
  const now = new Date(2026, 8, 22, 21, 18, 0);
  const today = new Date(2026, 8, 22, 9, 5, 0);
  const earlier = new Date(2026, 8, 19, 21, 18, 0);
  assert.equal(
    formatUpdatedTime(today.getTime(), "zh-CN", now),
    today.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
  );
  assert.equal(formatUpdatedTime(earlier.getTime(), "zh-CN", now), "3天前");
  assert.equal(formatUpdatedTime(earlier.getTime(), "en", now), "3 days ago");
  assert.equal(formatUpdatedTime(earlier.getTime(), "zh-TW", now), "3 天前");
});

test("formats compact sidebar times in every locale", () => {
  const now = new Date("2026-10-07T12:00:00.000Z");
  const ago = (ms) => new Date(now.getTime() - ms);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const cases = [
    [ago(59_999), "now", "刚刚", "剛剛", "الآن"],
    [ago(minute), "1m", "1分", "1分", "1 د"],
    [ago(59 * minute), "59m", "59分", "59分", "59 د"],
    [ago(hour), "1h", "1小时", "1小時", "1 س"],
    [ago(23 * hour + 59 * minute), "23h", "23小时", "23小時", "23 س"],
    [ago(day), "1d", "1天", "1天", "1 ي"],
    [ago(6 * day), "6d", "6天", "6天", "6 ي"],
    [ago(7 * day), "1w", "1周", "1週", "1 أسبوع"],
    [ago(29 * day), "4w", "4周", "4週", "4 أسبوع"],
    [ago(30 * day), "1mo", "1个月", "1個月", "1 شهر"],
    [ago(364 * day), "12mo", "12个月", "12個月", "12 شهر"],
    [ago(365 * day), "1y", "1年", "1年", "1 سنة"],
    [ago(800 * day), "2y", "2年", "2年", "2 سنة"],
  ];
  for (const [date, en, zhCN, zhTW, ar] of cases) {
    assert.equal(formatShortRelativeTime(date, "en", now), en);
    assert.equal(formatShortRelativeTime(date, "zh-CN", now), zhCN);
    assert.equal(formatShortRelativeTime(date, "zh-TW", now), zhTW);
    assert.equal(formatShortRelativeTime(date, "ar", now), ar);
  }
});

test("compact sidebar times accept ISO strings and tolerate odd input", () => {
  const now = new Date("2026-10-07T12:00:00.000Z");
  assert.equal(formatShortRelativeTime("2026-10-07T09:30:00.000Z", "en", now), "2h");
  assert.equal(formatShortRelativeTime("2026-10-08T12:00:00.000Z", "en", now), "now", "future dates count as now");
  assert.equal(formatShortRelativeTime("not a date", "en", now), "");
  assert.equal(formatShortRelativeTime(new Date(Number.NaN), "zh-CN", now), "");
  assert.equal(formatShortRelativeTime("2026-10-07T11:55:00.000Z", "de", now), "5m", "unknown locales use English");
  assert.equal(formatShortRelativeTime("2026-10-07T12:00:00.000Z", "fr", now), "à l’instant");
  assert.equal(formatShortRelativeTime("2026-10-07T11:55:00.000Z", "fr", now), "5 min");
  assert.equal(formatShortRelativeTime("2026-10-07T09:30:00.000Z", "fr", now), "2 h");
  assert.equal(formatShortRelativeTime("2026-10-04T12:00:00.000Z", "fr", now), "3 j");
  assert.equal(formatShortRelativeTime("2026-10-07T09:30:00.000Z", "ko", now), "2시간");
  assert.equal(formatShortRelativeTime("2026-10-07T12:00:00.000Z", "ko", now), "방금");
});

test("relative time moves to the next unit once the rounded count reaches it", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const ago = (ms) => formatRelativeTime(new Date(now.getTime() - ms), "en", now);
  assert.equal(ago(59_400), "59 seconds ago");
  assert.equal(ago(59_600), "1 minute ago");
  assert.equal(ago(59 * 60_000 + 40_000), "1 hour ago");
  assert.equal(ago(23 * 3_600_000 + 40 * 60_000), "1 day ago");
  assert.equal(ago(23 * 3_600_000 + 20 * 60_000), "23 hours ago");
  assert.equal(formatRelativeTime(new Date(now.getTime() + 59_600), "en", now), "in 1 minute");
});

test("relative time rounds half units consistently in both directions", () => {
  const relative = (ms) => formatRelativeTime(new Date(ms), "en", new Date(0));
  for (const [ms, duration] of [
    [59_500, "1 minute"],
    [59.5 * 60_000, "1 hour"],
    [23.5 * 3_600_000, "1 day"],
    [36 * 3_600_000, "2 days"],
  ]) {
    assert.equal(relative(-ms), `${duration} ago`);
    assert.equal(relative(ms), `in ${duration}`);
  }
  assert.equal(relative(-1), "0 seconds ago");
});
