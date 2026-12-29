import assert from "node:assert/strict";
import test from "node:test";
import { formatClock } from "./clock-format.ts";

test("a time reads as toLocaleTimeString() and toLocaleDateString() give it", () => {
  const now = new Date(2026, 5, 15, 12, 0, 0);
  const time = (date, seconds) => date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) });
  for (const seconds of [false, true]) {
    const today = new Date(2026, 5, 15, 9, 5, 7);
    assert.equal(formatClock(today.getTime(), { now, seconds }), time(today, seconds));
    const earlier = new Date(2026, 0, 2, 23, 59, 1);
    assert.equal(formatClock(earlier.getTime(), { now, seconds }), `${earlier.toLocaleDateString([], { month: "short", day: "numeric" })} ${time(earlier, seconds)}`);
    const lastYear = new Date(2025, 5, 15, 9, 5, 7);
    assert.equal(formatClock(lastYear.getTime(), { now, seconds }), `${lastYear.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })} ${time(lastYear, seconds)}`);
  }
});

test("a time zone changed while the page is open is followed", (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  const at = Date.UTC(2026, 5, 15, 3, 0);
  const shown = ["UTC", "Asia/Tokyo"].map((name) => {
    process.env.TZ = name;
    return [formatClock(at, { now: new Date(at) }), new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })];
  });
  for (const [formatted, expected] of shown) assert.equal(formatted, expected);
  assert.notEqual(shown[0][0], shown[1][0]);
});
