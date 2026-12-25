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

test("an image that came without its data shows from its URL once the entry is named; the page's own bubble stays", async (t) => {
  const { hook, emit, step } = await renderSession(t);
  const image = { data: Buffer.from("four").toString("base64"), mimeType: "image/png" };
  const left = { type: "image", source: { type: "url", media_type: "image/png", uploadBytes: 4 } };
  await hook.result.handleSend("look", [image]);
  await step();
  const [bubble] = hook.result.messages;

  await emit({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "look" }, left], timestamp: 100 } });
  await emit({ type: "user_message_entry", entryId: "p1", timestamp: 100 });
  assert.equal(hook.result.messages.length, 1);
  assert.equal(hook.result.messages[0], bubble, "the image it was sent with is still inline");

  await emit({ type: "message_end", message: { role: "user", content: [{ type: "text", text: "and this" }, left], timestamp: 200 } });
  await emit({ type: "user_message_entry", entryId: "s1", timestamp: 200 });
  const steer = hook.result.messages.at(-1);
  assert.match(steer.content[1].source.url, /^\/api\/sessions\/[^/]+\/entries\/s1\/user-image\?blockIndex=1$/);
  assert.equal(steer.content[1].source.uploadBytes, 4);
  assert.equal(hook.result.messages.length, 2);
  assert.equal(hook.result.liveUserEntryIds.get(steer), "s1");
});

test("a tool result's image shows from its URL once its entry is named", async (t) => {
  const { hook, emit, step } = await renderSession(t);
  await hook.result.handleSend("open the page");
  await step();
  const result = (id) => ({
    role: "toolResult", toolCallId: id, toolName: "read", timestamp: 100,
    content: [{ type: "text", text: "Read image file" }, { type: "image", source: { type: "url", media_type: "image/png" } }],
  });
  await emit({ type: "message_end", message: result("call-1") });
  await emit({ type: "message_end", message: result("call-2") });
  await emit({ type: "tool_result_entry", entryId: "r1", toolCallId: "call-1" });
  const [first, second] = hook.result.messages.slice(-2);
  assert.match(first.content[1].source.url, /^\/api\/sessions\/[^/]+\/entries\/r1\/tool-result-image\?blockIndex=1$/);
  assert.equal(second.content[1].source.url, undefined);
  // One the chat does not show, and one that has its URL, change nothing.
  const before = hook.result.messages;
  await emit({ type: "tool_result_entry", entryId: "r9", toolCallId: "call-9" });
  await emit({ type: "tool_result_entry", entryId: "r1", toolCallId: "call-1" });
  assert.equal(hook.result.messages, before);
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
