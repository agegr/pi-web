import assert from "node:assert/strict";
import test from "node:test";
import { renderSession } from "./__fixtures__/agent-session-harness.mjs";

// #1746: a user message sent during the run had no entry id until the run's
// end read the file, so it showed no "New session". The wrapper names its
// entry (`user_message_entry`) right after its `message_end`; the hook maps
// the message the transcript shows for it to that id, apart from `entryIds`.

test("the run's prompt and a steer take the entry ids the wrapper names after their message_end", async (t) => {
  const { hook, emit, step } = await renderSession(t);
  // The run's prompt: its bubble shows at once.
  await hook.result.handleSend("go");
  await step();
  const [bubble] = hook.result.messages;
  assert.equal(bubble.content, "go");
  const ids = () => hook.result.liveUserEntryIds;

  await emit({ type: "message_end", message: { role: "user", content: "go", timestamp: 100 } });
  assert.deepEqual(hook.result.messages, [bubble], "the bubble stays for its delivered prompt");
  assert.equal(hook.result.messages[0], bubble);
  await emit({ type: "user_message_entry", entryId: "p1", timestamp: 100 });
  assert.equal(ids().get(bubble), "p1");

  // A steer with the same text is its own message, with its own entry.
  await emit({ type: "message_end", message: { role: "user", content: "go", timestamp: 200 } });
  const steer = hook.result.messages.at(-1);
  assert.notEqual(steer, bubble);
  assert.equal(ids().get(steer), undefined);
  await emit({ type: "user_message_entry", entryId: "s1", timestamp: 200 });
  assert.equal(ids().get(steer), "s1");
  assert.equal(ids().get(bubble), "p1");

  // An entry whose message_end the chat did not show names nothing.
  await emit({ type: "prompt_done" });
  assert.equal(hook.result.agentRunning, false);
  await emit({ type: "message_end", message: { role: "user", content: "late", timestamp: 300 } });
  const before = ids();
  await emit({ type: "user_message_entry", entryId: "l1", timestamp: 300 });
  assert.equal(ids(), before);
});

test("a blank user message an extension command sends does not replace the command's bubble (#2222)", async (t) => {
  const { hook, emit, step } = await renderSession(t);
  await hook.result.handleSend("/context");
  await step();
  const [bubble] = hook.result.messages;
  await emit({ type: "message_end", message: { role: "user", content: [], timestamp: 100 } });
  await emit({ type: "user_message_entry", entryId: "b1", timestamp: 100 });
  assert.deepEqual(hook.result.messages, [bubble]);
  assert.equal(hook.result.liveUserEntryIds.size, 0);
});
