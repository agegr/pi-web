import assert from "node:assert/strict";
import test from "node:test";
import { forWindows, keyRecord } from "../web/input.ts";

test("Command+Option sends the original key as Ctrl+Alt, while AltGr still writes text", () => {
  const option = { code: "KeyL", key: "¬", metaKey: true, altKey: true };
  assert.deepEqual(keyRecord(forWindows(option), true, 0), Uint8Array.of(6, 6, 1, 108));
  const altGr = { code: "KeyQ", key: "@", ctrlKey: true, altKey: true };
  assert.equal(keyRecord(forWindows(altGr), true, 0), undefined);
  assert.equal(keyRecord(forWindows({ ...option, isComposing: true }), true, 0), undefined);
});

test("right Command becomes right Control on both press and release", () => {
  for (const down of [true, false]) {
    const key = { code: "MetaRight", key: "Meta", metaKey: down };
    assert.deepEqual(keyRecord(forWindows(key), down, 0), Uint8Array.of(4, +down, 0xe4, 0, down ? 2 : 0));
    assert.deepEqual(keyRecord(key, down, 0), Uint8Array.of(4, +down, 0xe7, 0, down ? 8 : 0));
  }
});
