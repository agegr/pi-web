import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { formatBucket } = await jiti.import("./ProviderUsageSummary.tsx");

const resetsAt = Date.UTC(2026, 8, 21, 3, 17) / 1_000;
const reset = (locale) => new Date(resetsAt * 1_000)
  .toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

test("a counted quota says when it resets, as a percentage does", () => {
  const counted = { id: "limit-0", label: "5h", unit: "count", remaining: 99, limit: 100, used: 1 };
  assert.equal(formatBucket({ ...counted, resetsAt }, "Available", "en"), `99 / 100 / ${reset("en")}`);
  assert.equal(formatBucket(counted, "Available", "en"), "99 / 100");
  const percent = { id: "weekly", label: "Weekly", unit: "percent", remaining: 60, limit: 100, resetsAt };
  assert.equal(formatBucket(percent, "Available", "en"), `60% / ${reset("en")}`);
});

test("the reset time follows the app's language, not the browser's", () => {
  const bucket = { id: "usage", label: "Overall", unit: "count", remaining: 100, limit: 100, resetsAt };
  assert.notEqual(reset("zh-CN"), reset("en"));
  assert.equal(formatBucket(bucket, "Available", "zh-CN"), `100 / 100 / ${reset("zh-CN")}`);
});
