import assert from "node:assert/strict";
import { test } from "node:test";
import { renderSession } from "./__fixtures__/agent-session-harness.mjs";

// The system prompt is nearly all of a session's state. The page holds the one it
// shows, so the read after each run names it and the reply carries only another one.

test("the state read after a run names the system prompt the page holds, and takes a changed one", async (t) => {
  const prompt = { text: "You are pi.", revision: "rev-1" };
  // As leaveOutKnownSystemPrompt() answers.
  const state = (known) => ({
    running: true,
    state: {
      isStreaming: false, isPromptRunning: false,
      ...(known === prompt.revision ? {} : { systemPrompt: prompt.text, systemPromptRevision: prompt.revision }),
    },
  });
  const knownIn = (url) => new URL(url, "http://localhost").searchParams.get("systemPrompt");
  const session = await renderSession(t, {
    server: { state: () => state(null), status: (_sid, url) => state(knownIn(url)) },
  });
  assert.equal(session.hook.result.systemPrompt, "You are pi.");

  const runReads = async () => {
    const before = session.requests.length;
    await session.emit({ type: "agent_start" }, { type: "agent_end", messages: [] });
    return session.requests.slice(before)
      .filter((request) => !request.command && request.url.startsWith("/api/agent/s1") && !request.url.includes("/lease"))
      .map((request) => knownIn(request.url))
      .filter((known) => known !== "0");
  };
  assert.deepEqual(await runReads(), ["rev-1"]);
  assert.equal(session.hook.result.systemPrompt, "You are pi.", "left out of the reply, still shown");

  Object.assign(prompt, { text: "You are pi, with a new skill.", revision: "rev-2" });
  assert.deepEqual(await runReads(), ["rev-1"]);
  assert.equal(session.hook.result.systemPrompt, "You are pi, with a new skill.");
  assert.deepEqual(await runReads(), ["rev-2"]);
});
