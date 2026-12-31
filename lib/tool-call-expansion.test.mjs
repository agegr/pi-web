import assert from "node:assert/strict";
import test from "node:test";

import {
  clearExpandedToolCalls,
  isToolCallCollapsed,
  isToolCallExpanded,
  setToolCallExpanded,
} from "./tool-call-expansion.ts";

test("remembers expanded tool calls across remounts by toolCallId", () => {
  clearExpandedToolCalls();
  assert.equal(isToolCallExpanded("call_1"), false);

  setToolCallExpanded("call_1", true);
  assert.equal(isToolCallExpanded("call_1"), true);
  assert.equal(isToolCallExpanded("call_2"), false);

  setToolCallExpanded("call_1", false);
  assert.equal(isToolCallExpanded("call_1"), false);
});

test("ignores tool calls without an id", () => {
  clearExpandedToolCalls();
  setToolCallExpanded(undefined, true);
  assert.equal(isToolCallExpanded(undefined, true), false);
  assert.equal(isToolCallCollapsed(undefined), false);
});

test("result images default to expanded, and an explicit collapse wins", () => {
  clearExpandedToolCalls();
  assert.equal(isToolCallExpanded("call_img", true), true);
  assert.equal(isToolCallCollapsed("call_img"), false);

  setToolCallExpanded("call_img", false);
  assert.equal(isToolCallExpanded("call_img", true), false);
  assert.equal(isToolCallCollapsed("call_img"), true);

  setToolCallExpanded("call_img", true);
  assert.equal(isToolCallExpanded("call_img"), true);
  assert.equal(isToolCallCollapsed("call_img"), false);

  clearExpandedToolCalls();
  assert.equal(isToolCallExpanded("call_img", true), true);
  assert.equal(isToolCallCollapsed("call_img"), false);
});
