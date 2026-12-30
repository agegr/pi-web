import assert from "node:assert/strict";
import test from "node:test";
import { formatClock } from "./clock-format.ts";

const american = { locale: "en-US", hourCycle: "h12" };
const german = { locale: "de-DE", hourCycle: "h23" };

test("a time reads as toLocaleTimeString() and toLocaleDateString() give it", () => {
  const now = new Date(2026, 5, 15, 12, 0, 0);
  const time = (date, seconds) => date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h12", ...(seconds ? { second: "2-digit" } : {}) });
  for (const seconds of [false, true]) {
    const today = new Date(2026, 5, 15, 9, 5, 7);
    assert.equal(formatClock(today.getTime(), "en", { now, seconds, browser: american }), time(today, seconds));
    const earlier = new Date(2026, 0, 2, 23, 59, 1);
    assert.equal(formatClock(earlier.getTime(), "en", { now, seconds, browser: american }), `${earlier.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${time(earlier, seconds)}`);
    const lastYear = new Date(2025, 5, 15, 9, 5, 7);
    assert.equal(formatClock(lastYear.getTime(), "en", { now, seconds, browser: american }), `${lastYear.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} ${time(lastYear, seconds)}`);
  }
});

test("a message's time is in the app's language, on the browser's clock", () => {
  const now = new Date(2026, 8, 22, 21, 18, 0);
  const today = new Date(2026, 8, 22, 14, 5, 7).getTime();
  const earlier = new Date(2026, 8, 19, 14, 5, 7).getTime();
  assert.match(formatClock(today, "en", { now, browser: american }), /^02:05\sPM$/);
  assert.match(formatClock(earlier, "en", { now, browser: american }), /^Sep 19 02:05\sPM$/);
  assert.equal(formatClock(earlier, "zh-CN", { now, browser: american }), "9\u670819\u65e5 \u4e0b\u534802:05");
  // No German in the app: English words, and still a 24 hour clock.
  assert.equal(formatClock(earlier, "en", { now, browser: german }), "Sep 19 14:05");
  assert.equal(formatClock(today, "en", { now, browser: german, seconds: true }), "14:05:07");
  // The same language keeps its regional form.
  assert.match(formatClock(earlier, "en", { now, browser: { locale: "en-GB", hourCycle: "h23" } }), /^19 Sept? 14:05$/);
  assert.match(formatClock(earlier, "en", { now: new Date(2027, 0, 1), browser: american }), /^Sep 19, 2026 /);
});

test("a dated time of today keeps its date", () => {
  const now = new Date(2026, 8, 22, 21, 18, 0);
  const today = new Date(2026, 8, 22, 14, 5, 7).getTime();
  assert.equal(formatClock(today, "en", { now, browser: german, dated: true }), "Sep 22 14:05");
});

test("a time zone changed while the page is open is followed", (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  const at = Date.UTC(2026, 5, 15, 3, 0);
  const shown = ["UTC", "Asia/Tokyo"].map((name) => {
    process.env.TZ = name;
    return [formatClock(at, "en", { now: new Date(at), browser: german }), new Date(at).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })];
  });
  for (const [formatted, expected] of shown) assert.equal(formatted, expected);
  assert.notEqual(shown[0][0], shown[1][0]);
});
