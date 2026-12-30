import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { HOST_HISTORY_LIMIT, parseHostHistory, addHostHistoryEntry, mergeHostOptions } = await jiti.import("./RemoteControl.tsx");

test("parseHostHistory ignores missing, invalid and non-array data", () => {
  assert.deepEqual(parseHostHistory(null), []);
  assert.deepEqual(parseHostHistory(""), []);
  assert.deepEqual(parseHostHistory("not json"), []);
  assert.deepEqual(parseHostHistory(JSON.stringify({ host: "a" })), []);
});

test("parseHostHistory trims, drops empties, dedupes and caps entries", () => {
  assert.deepEqual(
    parseHostHistory(JSON.stringify([" 10.0.0.1 ", "", "  ", 42, null, "10.0.0.1", "example.com"])),
    ["10.0.0.1", "example.com"],
  );
  const many = Array.from({ length: HOST_HISTORY_LIMIT + 3 }, (_, index) => `host-${index}`);
  assert.deepEqual(parseHostHistory(JSON.stringify(many)), many.slice(0, HOST_HISTORY_LIMIT));
});

test("addHostHistoryEntry moves an existing host to the front and caps the list", () => {
  assert.deepEqual(addHostHistoryEntry(["a", "b"], "b"), ["b", "a"]);
  assert.deepEqual(addHostHistoryEntry(["a", "b"], " c "), ["c", "a", "b"]);
  const full = Array.from({ length: HOST_HISTORY_LIMIT }, (_, index) => `host-${index}`);
  assert.deepEqual(addHostHistoryEntry(full, "new"), ["new", ...full.slice(0, HOST_HISTORY_LIMIT - 1)]);
  const unchanged = ["a"];
  assert.equal(addHostHistoryEntry(unchanged, "   "), unchanged);
});

test("mergeHostOptions appends the configured host once", () => {
  assert.deepEqual(mergeHostOptions(["a"], "b"), ["a", "b"]);
  assert.deepEqual(mergeHostOptions(["a", "b"], " b "), ["a", "b"]);
  assert.deepEqual(mergeHostOptions(["a"], undefined), ["a"]);
  assert.deepEqual(mergeHostOptions([], ""), []);
});
