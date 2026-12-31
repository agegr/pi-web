import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { formatBucket } = await jiti.import("./ProviderUsageSummary.tsx");

// A British browser: day before month, on a 24 hour clock.
const { resolvedOptions } = Intl.DateTimeFormat.prototype;
Intl.DateTimeFormat.prototype.resolvedOptions = function () {
  return { ...resolvedOptions.call(this), locale: "en-GB", hourCycle: "h23" };
};
after(() => { Intl.DateTimeFormat.prototype.resolvedOptions = resolvedOptions; });

const today = new Date();
const resetsAt = new Date(today.getFullYear(), 4, 21, 15, 4).getTime() / 1_000;

test("a counted quota says when it resets, as a percentage does, on the browser's clock", () => {
  const counted = { id: "limit-0", label: "5h", unit: "count", remaining: 99, limit: 100, used: 1 };
  assert.equal(formatBucket({ ...counted, resetsAt }, "Available", "en"), "99 / 100 / 21 May 15:04");
  assert.equal(formatBucket(counted, "Available", "en"), "99 / 100");
  const percent = { id: "weekly", label: "Weekly", unit: "percent", remaining: 60, limit: 100, resetsAt };
  assert.equal(formatBucket(percent, "Available", "en"), "60% / 21 May 15:04");
});

test("the reset time is in the app's language", () => {
  const bucket = { id: "usage", label: "Overall", unit: "count", remaining: 100, limit: 100, resetsAt };
  assert.equal(formatBucket(bucket, "Available", "zh-CN"), "100 / 100 / 5\u670821\u65e5 15:04");
});

test("a reset later today still names the day", () => {
  const at = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 15, 4).getTime() / 1_000;
  const bucket = { id: "5h", label: "5h", unit: "percent", remaining: 60, limit: 100, resetsAt: at };
  assert.match(formatBucket(bucket, "Available", "zh-CN"), /^60% \/ \d+\u6708\d+\u65e5 15:04$/);
});
