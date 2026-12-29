import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { beginActivityPoll, createStreamActivity, getActivity, subscribeActivity } = await jiti.import("./session-activity-store.ts");

afterEach(() => beginActivityPoll()([]));

const model = { provider: "proxy", modelId: "gpt-5" };
const read = { type: "tool_execution_start", toolCallId: "one", toolName: "read" };
const shell = { type: "tool_execution_start", toolCallId: "two", toolName: "bash" };

test("a poll notifies once, preserves equal snapshots and drops missing and idle rows", (t) => {
  let notifications = 0;
  const unsubscribe = subscribeActivity(() => notifications++);
  t.after(unsubscribe);
  const poll = () => beginActivityPoll()(["a", "b"], { a: { kind: "read" }, b: { kind: "edit", count: 2 } });
  poll();
  const a = getActivity("a");
  const b = getActivity("b");
  poll();
  assert.equal(getActivity("a"), a);
  assert.equal(getActivity("b"), b);
  assert.equal(notifications, 1);
  beginActivityPoll()(["a", "b"], { a: { kind: "read" }, b: { kind: "edit", count: 3 } });
  assert.equal(getActivity("a"), a);
  assert.deepEqual(getActivity("b"), { kind: "edit", count: 3 });
  assert.equal(notifications, 2);
  unsubscribe();
  beginActivityPoll()(["a"], { b: { kind: "edit" } });
  assert.equal(getActivity("a"), undefined);
  assert.equal(getActivity("b"), undefined);
  assert.equal(notifications, 2);
});

test("model and thinking transitions publish once per phase, including a mid-reply snapshot", (t) => {
  const stream = createStreamActivity();
  let notifications = 0;
  t.after(subscribeActivity(() => notifications++));
  stream.start("a", model);
  assert.deepEqual(getActivity("a"), { kind: "openai" });
  stream.message("a", { role: "assistant", provider: "anthropic", model: "claude", content: [{ type: "thinking" }] }, "start");
  const thinking = getActivity("a");
  assert.deepEqual(thinking, { kind: "thinking" });
  for (let i = 0; i < 100; i++) stream.delta("a", "thinking_delta");
  assert.equal(getActivity("a"), thinking);
  stream.delta("a", "thinking_end");
  stream.delta("a", "text_start");
  for (let i = 0; i < 100; i++) stream.delta("a", "text_delta");
  assert.deepEqual(getActivity("a"), { kind: "claude" });
  assert.equal(notifications, 3);
  stream.delta("a", "thinking_start");
  assert.deepEqual(getActivity("a"), { kind: "thinking" });
  stream.delta("a", "toolcall_start");
  assert.deepEqual(getActivity("a"), { kind: "claude" });
});

test("tool starts use the reply's arguments, count distinct calls and restore the previous activity", () => {
  const stream = createStreamActivity();
  stream.start("a", model);
  stream.message("a", { role: "assistant", model: "gpt-5", provider: "proxy", content: [
    { type: "toolCall", toolCallId: "two", toolName: "bash", input: { command: "git status" } },
  ] }, "end");
  stream.toolStart("a", read);
  stream.toolStart("a", shell);
  stream.toolStart("a", shell);
  assert.deepEqual(getActivity("a"), { kind: "git", count: 2 });
  beginActivityPoll()(["a"], { a: { kind: "git", count: 2 } });
  stream.toolEnd("a", "two");
  assert.deepEqual(getActivity("a"), { kind: "read" });
  stream.toolEnd("a", "one");
  assert.deepEqual(getActivity("a"), { kind: "openai" });
  stream.end("a");
  assert.equal(getActivity("a"), undefined);
});

test("reconnect forgets missed tool ends and a later poll refines a replay without arguments", () => {
  const stream = createStreamActivity();
  stream.start("a", model);
  stream.toolStart("a", read);
  stream.start("a", model);
  stream.toolStart("a", shell);
  assert.deepEqual(getActivity("a"), { kind: "bash" });
  beginActivityPoll()(["a"], { a: { kind: "python" } });
  assert.deepEqual(getActivity("a"), { kind: "python" });
  stream.toolEnd("a", "two");
  assert.deepEqual(getActivity("a"), { kind: "openai" });
});

test("in-flight polls cannot erase newer activity or resurrect a finished run", () => {
  const stream = createStreamActivity();
  const first = beginActivityPoll();
  stream.start("a", model);
  first(["b"], { b: { kind: "read" } });
  assert.deepEqual(getActivity("a"), { kind: "openai" });
  assert.deepEqual(getActivity("b"), { kind: "read" });
  beginActivityPoll()(["a"]);
  assert.deepEqual(getActivity("a"), { kind: "openai" });
  assert.equal(getActivity("b"), undefined);
  const second = beginActivityPoll();
  stream.end("a");
  second(["a"], { a: { kind: "thinking" } });
  assert.equal(getActivity("a"), undefined);
});
