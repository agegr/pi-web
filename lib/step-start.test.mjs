import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { toolCallStartTimes, formatStepStart } = await jiti.import("./step-start.ts");

const call = (id) => ({ type: "toolCall", toolCallId: id, toolName: "read", input: {} });
const message = (ids, timestamp = 1_000) => ({ role: "assistant", content: [{ type: "text", text: "x" }, ...ids.map(call)], timestamp });
const result = (id, timestamp, durationMs) => ({ role: "toolResult", toolCallId: id, toolName: "read", content: [], isError: false, timestamp, ...(durationMs === undefined ? {} : { durationMs }) });
const results = (...list) => new Map(list.map((r) => [r.toolCallId, r]));
const starts = (msg, map) => Object.fromEntries(toolCallStartTimes(msg, map));

test("a single call starts its duration before its result", () => {
  assert.deepEqual(starts(message(["a"]), results(result("a", 5_000, 1_500))), { a: 3_500 });
});

test("sequential calls each start their own duration before their result", () => {
  // a ran 2000..3000, b 3000..7000: b's result came 4000 after a's, as long as b ran.
  assert.deepEqual(starts(message(["a", "b"]), results(result("a", 3_000, 1_000), result("b", 7_000, 4_000))), { a: 2_000, b: 3_000 });
});

test("a parallel batch shares its slowest call's start, whichever call is slowest", () => {
  // Both started at 2000; pi created both results when the batch ended at 6000.
  const slowFirst = results(result("a", 6_000, 4_000), result("b", 6_001, 500));
  assert.deepEqual(starts(message(["a", "b"]), slowFirst), { a: 2_000, b: 2_000 });
  const slowLast = results(result("a", 6_000, 500), result("b", 6_001, 4_000));
  assert.deepEqual(starts(message(["a", "b"]), slowLast), { a: 2_001, b: 2_001 });
});

test("a result without durationMs falls back to the message's start and splits batches", () => {
  const map = results(result("a", 4_000, 1_000), result("b", 4_000), result("c", 4_001, 2_000));
  assert.deepEqual(starts(message(["a", "b", "c"], 1_000), map), { a: 3_000, b: 1_000, c: 2_001 });
});

test("a call without a result has no start", () => {
  assert.deepEqual(starts(message(["a", "b"]), results(result("a", 4_000, 1_000))), { a: 3_000 });
  assert.deepEqual(starts(message(["a"]), undefined), {});
});

test("a start on another day carries its date", () => {
  const now = new Date(2026, 11, 18, 12, 0, 0);
  const sameDay = formatStepStart(new Date(2026, 11, 18, 9, 5, 7).getTime(), "en", now);
  const otherDay = formatStepStart(new Date(2026, 11, 17, 9, 5, 7).getTime(), "en", now);
  assert.match(sameDay, /05/);
  assert.match(sameDay, /07/);
  assert.ok(otherDay.length > sameDay.length);
  assert.ok(otherDay.endsWith(sameDay));
});
