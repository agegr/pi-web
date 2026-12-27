import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

const KEY = "pi-web:rich-responses";

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

async function setup(t, options = {}, initialStorage = {}) {
  const session = await renderSession(t, options);
  const local = storage(initialStorage);
  globalThis.window.localStorage = local;
  return { ...session, local };
}

function promptCommands(session) {
  return session.commands().filter((command) => command.type === "prompt");
}

test("default off leaves every prompt command without the rich responses flag", async (t) => {
  const env = await setup(t);
  await env.hook.result.handleSend("hello");
  await env.step();
  const [prompt] = promptCommands(env);
  assert.ok(prompt);
  assert.equal(prompt.message, "hello");
  assert.equal(Object.hasOwn(prompt, "richResponses"), false);
});

test("an opted-in normal session sends the flag on direct prompts and follows later off", async (t) => {
  const env = await setup(t, {}, { [KEY]: "true" });
  await env.hook.result.handleSend("first");
  await env.step();
  let prompts = promptCommands(env);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].richResponses, 1);

  await env.emit({ type: "prompt_done" });
  // Another tab or the same browser turns it off before the next prompt.
  env.local.values.set(KEY, "false");
  await env.hook.result.handleSend("second");
  await env.step();
  prompts = promptCommands(env);
  assert.equal(prompts.length, 2);
  assert.equal(Object.hasOwn(prompts[1], "richResponses"), false);
});

test("fresh composer sends the flag for an enabled normal session", async (t) => {
  const env = await setup(t, { session: null, server: { newSessionId: "s1" } }, { [KEY]: "true" });
  const sending = env.hook.result.handleSend("first");
  await env.step();
  // The new session's event stream connects before its first prompt goes out.
  await env.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  await sending;
  await env.step();
  const prompts = promptCommands(env);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].sid, "s1");
  assert.equal(prompts[0].richResponses, 1);
});

test("Chat only, side chats and subagents never send the flag", async (t) => {
  for (const [label, options] of [
    ["Chat only", { server: { read: (sid) => sessionRead(sid, { toolNames: [] }) } }],
    ["side chat", { session: { id: "s1", cwd: "/project", path: "/s1.jsonl", name: "s1", relation: { kind: "side", parentSessionId: "parent" } } }],
    ["subagent", { session: { id: "s1", cwd: "/project", path: "/s1.jsonl", name: "s1", relation: { kind: "subagent", parentSessionId: "parent" } } }],
  ]) {
    const env = await setup(t, options, { [KEY]: "true" });
    if (label === "Chat only") assert.equal(env.hook.result.toolPreset, "none");
    await env.hook.result.handleSend("hello");
    await env.step();
    const [prompt] = promptCommands(env);
    assert.ok(prompt, label);
    assert.equal(Object.hasOwn(prompt, "richResponses"), false, label);
    await env.teardown();
  }
});

test("queued steer and follow-up prompts do not carry the flag", async (t) => {
  const env = await setup(t, {}, { [KEY]: "true" });
  await env.hook.result.handleSteer("steer text");
  await env.step();
  await env.hook.result.handleFollowUp("follow text");
  await env.step();
  const prompts = promptCommands(env);
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0].streamingBehavior, "steer");
  assert.equal(prompts[1].streamingBehavior, "followUp");
  for (const prompt of prompts) assert.equal(Object.hasOwn(prompt, "richResponses"), false);
});
