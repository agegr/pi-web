import assert from "node:assert/strict";
import test from "node:test";
import { deferred, jiti, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// #2367: an extension command that writes nothing to the session file leaves
// `snapshotRevision` and `entryIds` unchanged. `loadSession()` after settlement
// must replace the screen (and view cache) so the optimistic command bubble
// disappears without a page reload, while mid-run reads keep an active bubble.

const { getSessionViewSnapshot } = await jiti.import("@/lib/session-view-cache");

function savedRead(sid, messages, entryIds, revision = "rev-1") {
  return sessionRead(sid, {
    leafId: entryIds.at(-1) ?? null,
    snapshotRevision: revision,
    context: {
      messages,
      entryIds,
      oldestEntryId: entryIds[0] ?? null,
      hasMore: false,
      turnsBefore: 0,
    },
  });
}

test("a slash command that writes no entry drops its optimistic bubble when prompt_done reloads the session", async (t) => {
  const savedMessages = [
    { role: "user", content: "hello", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2 },
  ];
  const savedEntryIds = ["e1", "e2"];
  const { hook, emit, step } = await renderSession(t, {
    server: {
      read: (sid) => savedRead(sid, savedMessages, savedEntryIds),
    },
  });

  await hook.result.handleSend("/antigravity-usage");
  await step();
  assert.equal(hook.result.messages.length, 3);
  assert.equal(hook.result.messages[2].content, "/antigravity-usage");

  await emit({ type: "prompt_done" });
  await step();

  assert.equal(hook.result.agentRunning, false);
  assert.deepEqual(
    hook.result.messages.map((m) => m.role),
    ["user", "assistant"],
  );
  assert.deepEqual(hook.result.entryIds, savedEntryIds);
  const cached = getSessionViewSnapshot("s1");
  assert.equal(cached?.messages.length, 2);
  assert.deepEqual(cached?.entryIds, savedEntryIds);
});

test("fast prompt_done before handleSend renders still drops the optimistic command bubble", async (t) => {
  const savedMessages = [
    { role: "user", content: "hello", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2 },
  ];
  const savedEntryIds = ["e1", "e2"];
  const { hook, emit, step } = await renderSession(t, {
    server: {
      read: (sid) => savedRead(sid, savedMessages, savedEntryIds),
    },
  });

  // No step() between handleSend and prompt_done: messagesRef must already reflect the append.
  await hook.result.handleSend("/context");
  await emit({ type: "prompt_done" });
  await step();

  assert.equal(hook.result.agentRunning, false);
  assert.equal(hook.result.messages.length, 2);
  assert.equal(getSessionViewSnapshot("s1")?.messages.length, 2);
});

test("missed SSE settled via waitForPromptSettlement drops the optimistic command bubble", async (t) => {
  const savedMessages = [
    { role: "user", content: "hello", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2 },
  ];
  const savedEntryIds = ["e1", "e2"];
  const { hook, step, tick } = await renderSession(t, {
    server: {
      read: (sid) => savedRead(sid, savedMessages, savedEntryIds),
      status: () => ({ running: false, state: { isStreaming: false, isPromptRunning: false } }),
    },
  });

  await hook.result.handleSend("/antigravity-usage");
  await step();
  assert.equal(hook.result.messages.length, 3);

  await tick(800);
  await step();

  assert.equal(hook.result.agentRunning, false);
  assert.equal(hook.result.messages.length, 2);
  assert.equal(getSessionViewSnapshot("s1")?.messages.length, 2);
});

test("dropping a command bubble keeps earlier paged-in history while reading history", async (t) => {
  const allMessages = Array.from({ length: 4 }, (_, i) => (
    i % 2 === 0
      ? { role: "user", content: `prompt ${i + 1}`, timestamp: i + 1 }
      : { role: "assistant", content: [{ type: "text", text: `answer ${i + 1}` }], timestamp: i + 1 }
  ));
  const allIds = ["e1", "e2", "e3", "e4"];
  let reads = 0;
  const { hook, emit, step } = await renderSession(t, {
    props: { isReadingHistory: () => true },
    server: {
      read: (sid) => {
        reads += 1;
        const start = reads === 1 ? 0 : 2;
        return sessionRead(sid, {
          leafId: "e4",
          snapshotRevision: "rev-4",
          context: {
            messages: allMessages.slice(start),
            entryIds: allIds.slice(start),
            oldestEntryId: allIds[start],
            hasMore: start > 0,
            turnsBefore: start / 2,
          },
        });
      },
    },
  });

  assert.deepEqual(hook.result.entryIds, allIds);
  await hook.result.handleSend("/context");
  await step();
  assert.equal(hook.result.messages.length, 5);

  await emit({ type: "prompt_done" });
  await step();

  assert.deepEqual(hook.result.entryIds, allIds);
  assert.equal(hook.result.messages.length, 4);
  assert.equal(getSessionViewSnapshot("s1")?.messages.length, 4);
});

test("a mid-run SSE reconnect with unchanged revision keeps the active optimistic bubble without caching it", async (t) => {
  const savedMessages = [
    { role: "user", content: "hello", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2 },
  ];
  const savedEntryIds = ["e1", "e2"];
  let reads = 0;
  let promptRunning = false;
  const { hook, emit, open, requests, step, tick } = await renderSession(t, {
    server: {
      read: (sid) => {
        reads += 1;
        return savedRead(sid, savedMessages, savedEntryIds);
      },
      status: () => ({ running: promptRunning, state: { isStreaming: false, isPromptRunning: promptRunning } }),
      state: () => ({ running: promptRunning, state: { isStreaming: false, isPromptRunning: promptRunning } }),
      commands: {
        prompt: () => {
          promptRunning = true;
          return {};
        },
      },
    },
  });

  await hook.result.handleSend("/antigravity-usage");
  await step();
  assert.equal(hook.result.messages.length, 3);
  const readsBeforeDrop = reads;

  // Simulate an SSE drop and reconnect while the slash command is still running.
  const stream = open().at(-1);
  assert.ok(stream);
  stream.onerror?.();
  await tick(1000);
  await emit({ type: "connected", sessionId: "s1", isStreaming: false, isPromptRunning: true });
  await step();

  assert.ok(reads > readsBeforeDrop, "reconnect triggered a session reload");
  assert.ok(requests.some((r) => r.url.startsWith("/api/sessions/s1?")), "re-read hit the session route");
  assert.equal(hook.result.messages.length, 3);
  assert.equal(hook.result.messages[2].content, "/antigravity-usage");
  assert.equal(getSessionViewSnapshot("s1")?.messages.length, 2);

  await emit({ type: "prompt_done" });
  await step();

  assert.equal(hook.result.messages.length, 2);
  assert.equal(getSessionViewSnapshot("s1")?.messages.length, 2);
});

test("prompt_done during a reconnect load suspended on /state still starts a fresh read and drops the bubble", async (t) => {
  const savedMessages = [
    { role: "user", content: "hello", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2 },
  ];
  const savedEntryIds = ["e1", "e2"];
  let promptRunning = false;
  let stateCalls = 0;
  let reads = 0;
  const reconnectState = deferred();
  const { hook, emit, open, step, tick } = await renderSession(t, {
    server: {
      read: (sid) => {
        reads += 1;
        return savedRead(sid, savedMessages, savedEntryIds);
      },
      status: () => ({ running: promptRunning, state: { isStreaming: false, isPromptRunning: promptRunning } }),
      state: () => {
        stateCalls += 1;
        // First call is mount (stateCalls === 1); second is the reconnect while the command runs.
        if (stateCalls === 2) return reconnectState.promise;
        return { running: promptRunning, state: { isStreaming: false, isPromptRunning: promptRunning } };
      },
      commands: {
        prompt: () => {
          promptRunning = true;
          return {};
        },
      },
    },
  });

  await hook.result.handleSend("/antigravity-usage");
  await step();
  assert.equal(hook.result.messages.length, 3);
  const readsBeforeDrop = reads;

  // Drop SSE and reconnect while the command runs; /api/sessions/s1 resolves (keeping the bubble)
  // while /api/sessions/s1/state is still suspended.
  open().at(-1).onerror?.();
  await tick(1000);
  await emit({ type: "connected", sessionId: "s1", isStreaming: false, isPromptRunning: true });
  await step();
  assert.equal(reads, readsBeforeDrop + 1);
  assert.equal(hook.result.messages.length, 3);

  // prompt_done arrives before the reconnect /state resolves.
  promptRunning = false;
  await emit({ type: "prompt_done" });
  reconnectState.resolve({ running: false, state: { isStreaming: false, isPromptRunning: false } });
  await step();

  assert.ok(reads > readsBeforeDrop + 1, "prompt_done must invalidate and start a fresh session read");
  assert.equal(hook.result.agentRunning, false);
  assert.equal(hook.result.messages.length, 2);
  assert.equal(getSessionViewSnapshot("s1")?.messages.length, 2);
});

test("prompt_done drops a slash-command bubble synchronously before the reload resolves", async (t) => {
  const savedMessages = [
    { role: "user", content: "hello", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2 },
  ];
  const savedEntryIds = ["e1", "e2"];
  let reads = 0;
  const reloadRead = deferred();
  const { hook, emit, step } = await renderSession(t, {
    server: {
      read: (sid) => {
        reads += 1;
        // First read is mount; second read is triggered by prompt_done.
        if (reads === 2) return reloadRead.promise;
        return savedRead(sid, savedMessages, savedEntryIds);
      },
    },
  });

  await hook.result.handleSend("/antigravity-usage");
  await step();
  assert.equal(hook.result.messages.length, 3);
  assert.equal(hook.result.messages[2].content, "/antigravity-usage");

  await emit({ type: "prompt_done" });

  // Immediately after prompt_done, before GET /api/sessions/s1 resolves.
  assert.equal(reads, 2);
  assert.equal(hook.result.agentRunning, false);
  assert.equal(hook.result.messages.length, 2);

  reloadRead.resolve(savedRead("s1", savedMessages, savedEntryIds));
  await step();

  assert.equal(hook.result.messages.length, 2);
  assert.equal(getSessionViewSnapshot("s1")?.messages.length, 2);
});

test("prompt_done keeps a non-slash prompt bubble until the reload resolves", async (t) => {
  const savedMessages = [
    { role: "user", content: "hello", timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2 },
  ];
  const savedEntryIds = ["e1", "e2"];
  let reads = 0;
  const reloadRead = deferred();
  const { hook, emit, step } = await renderSession(t, {
    server: {
      read: (sid) => {
        reads += 1;
        if (reads === 2) return reloadRead.promise;
        return savedRead(sid, savedMessages, savedEntryIds);
      },
    },
  });

  await hook.result.handleSend("follow-up question");
  await step();
  assert.equal(hook.result.messages.length, 3);

  await emit({ type: "prompt_done" });

  // Non-slash prompt stays visible until loadSession resolves.
  assert.equal(reads, 2);
  assert.equal(hook.result.agentRunning, false);
  assert.equal(hook.result.messages.length, 3);
  assert.equal(hook.result.messages[2].content, "follow-up question");

  reloadRead.resolve(savedRead("s1", savedMessages, savedEntryIds));
  await step();

  assert.equal(hook.result.messages.length, 2);
  assert.equal(getSessionViewSnapshot("s1")?.messages.length, 2);
});
