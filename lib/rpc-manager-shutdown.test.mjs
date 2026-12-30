import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { registerSessionLivenessProvider } = await jiti.import("./session-liveness.ts");

/** pi's entry reads beside `getEntries()`, over whatever this fake's `getEntries()` returns. */
const entryReads = {
  getEntryCount() { return this.getEntries().length; },
  getLeafEntry() { return this.getEntries().at(-1); },
  getEntry(id) { return this.getEntries().find((entry) => entry.id === id); },
};

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function makePromptInner(prompt) {
  return {
    sessionId: "session-1",
    isBashRunning: false,
    isStreaming: false,
    extensionRunner: {},
    sessionManager: { getCwd: () => "/tmp", getSessionName: () => undefined, getEntries: () => [], ...entryReads },
    // The session-level prompt the SDK renders from its current options.
    systemPrompt: "",
    agent: { state: {} },
    getContextUsage: () => null,
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    clearQueue: () => ({ steering: [], followUp: [] }),
    prompt,
    dispose() {},
  };
}

test("get_state waits for extension resources before returning the system prompt", async (t) => {
  let finishBinding;
  const inner = makePromptInner(() => Promise.resolve());
  inner.systemPrompt = "before extensions";
  inner.bindExtensions = () => new Promise((resolve) => {
    finishBinding = () => {
      // Binding extensions can rewrite the prompt, so get_state must read it afterwards.
      inner.systemPrompt = "after extensions";
      resolve();
    };
  });

  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  wrapper.beginExtensionBinding();

  let settled = false;
  const statePromise = wrapper.send({ type: "get_state" }).then((state) => {
    settled = true;
    return state;
  });
  await nextTurn();

  assert.equal(settled, false);
  finishBinding();
  const state = await statePromise;

  assert.equal(state.systemPrompt, "after extensions");
});

test("get_state reports the prompt of a session that has not run anything yet", async (t) => {
  // Pi 0.86 replays agent.state.systemPrompt from the transcript, so it is empty until the
  // first run persists a system message. Reporting that empty string made the System panel
  // claim "the prompt is empty (tools are disabled)" on every brand-new session.
  const inner = makePromptInner(() => Promise.resolve());
  Object.defineProperty(inner.agent.state, "systemPrompt", {
    get: () => "",
    enumerable: true,
  });
  inner.systemPrompt = "Pi rendered prompt";

  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  const state = await wrapper.send({ type: "get_state" });
  assert.equal(state.systemPrompt, "Pi rendered prompt");
});

test("get_state reports active time over the wrapper's entries", async (t) => {
  const inner = makePromptInner(() => Promise.resolve());
  const entries = [
    { type: "message", id: "u", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: "hi" } },
    { type: "message", id: "a", parentId: "u", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "assistant", content: [] } },
  ];
  inner.sessionManager.getEntries = () => entries;

  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  const state = await wrapper.send({ type: "get_state" });
  assert.equal(state.totalActiveMs, 3000);
});

test("get_state keeps reporting the replayed prompt once the transcript has one", async (t) => {
  // After a run the session getter falls back to the base options, which no longer carry the
  // sections a before_agent_start handler changed for that run; the transcript still does.
  const inner = makePromptInner(() => Promise.resolve());
  Object.defineProperty(inner.agent.state, "systemPrompt", {
    get: () => "base prompt\n\nextension section",
    enumerable: true,
  });
  inner.systemPrompt = "base prompt";

  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  const state = await wrapper.send({ type: "get_state" });
  assert.equal(state.systemPrompt, "base prompt\n\nextension section");
});

test("prompt commands wait for SDK preflight acceptance before acknowledging", async (t) => {
  let acceptPreflight;
  let finishPrompt;
  const inner = makePromptInner((_message, options) => new Promise((resolve) => {
    acceptPreflight = () => options.preflightResult("started");
    finishPrompt = resolve;
  }));
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  const events = [];
  wrapper.onEvent((event) => events.push(event));

  let acknowledged = false;
  const sending = wrapper.send({ type: "prompt", message: "hello" }).then(() => {
    acknowledged = true;
  });
  await nextTurn();

  assert.equal(acknowledged, false);
  assert.equal(wrapper.isRunning(), true);

  acceptPreflight();
  await sending;

  assert.equal(acknowledged, true);
  assert.equal(wrapper.isRunning(), true);
  assert.equal(events.some((event) => event.type === "prompt_done"), false);

  finishPrompt();
  await nextTurn();

  assert.equal(wrapper.isRunning(), false);
  assert.equal(events.filter((event) => event.type === "prompt_done").length, 1);
});

test("completion notification waits for an accepted agent run to become idle", async (t) => {
  let finishPrompt;
  let sdkListener;
  const completed = [];
  const inner = makePromptInner((_message, options) => new Promise((resolve) => {
    inner.isStreaming = true;
    options.preflightResult("started");
    finishPrompt = () => {
      inner.isStreaming = false;
      resolve();
    };
  }));
  inner.subscribe = (listener) => {
    sdkListener = listener;
    return () => {};
  };

  const wrapper = new AgentSessionWrapper(inner, {
    onAgentRunComplete: (sessionId) => completed.push(sessionId),
  });
  t.after(() => wrapper.destroy());
  wrapper.start();

  await wrapper.send({ type: "prompt", message: "hello" });
  sdkListener({ type: "agent_start" });
  sdkListener({ type: "agent_end" });
  sdkListener({ type: "agent_end" });
  inner.isStreaming = false;
  sdkListener({ type: "agent_settled" });
  assert.deepEqual(completed, []);

  finishPrompt();
  await nextTurn();
  assert.deepEqual(completed, ["session-1"]);

  sdkListener({ type: "agent_settled" });
  assert.deepEqual(completed, ["session-1"]);
});

test("a stopped run announces nothing, and its prompt_done says it was stopped", async (t) => {
  let finishPrompt;
  let sdkListener;
  const completed = [];
  const events = [];
  const inner = makePromptInner((_message, options) => new Promise((resolve) => {
    inner.isStreaming = true;
    options.preflightResult("started");
    finishPrompt = (aborted) => {
      // The SDK settles the run before prompt() resolves.
      inner.isStreaming = false;
      sdkListener({ type: "agent_settled", aborted });
      resolve();
    };
  }));
  inner.subscribe = (listener) => {
    sdkListener = listener;
    return () => {};
  };

  const wrapper = new AgentSessionWrapper(inner, {
    onAgentRunComplete: (sessionId) => completed.push(sessionId),
  });
  t.after(() => wrapper.destroy());
  wrapper.start();
  wrapper.onEvent((event) => events.push(event));

  await wrapper.send({ type: "prompt", message: "stop me" });
  sdkListener({ type: "agent_start" });
  finishPrompt(true);
  await nextTurn();
  assert.deepEqual(completed, []);
  assert.deepEqual(events.filter((event) => event.type === "prompt_done"), [{ type: "prompt_done", aborted: true }]);

  // The next prompt that finishes is announced again.
  await wrapper.send({ type: "prompt", message: "finish" });
  sdkListener({ type: "agent_start" });
  finishPrompt(false);
  await nextTurn();
  assert.deepEqual(completed, ["session-1"]);
  assert.deepEqual(events.filter((event) => event.type === "prompt_done").at(-1), { type: "prompt_done" });
});

test("completion notification covers extension-injected runs without an SSE client", (t) => {
  let sdkListener;
  const completed = [];
  const inner = makePromptInner(() => Promise.resolve());
  inner.subscribe = (listener) => {
    sdkListener = listener;
    return () => {};
  };

  const wrapper = new AgentSessionWrapper(inner, {
    onAgentRunComplete: (sessionId) => completed.push(sessionId),
  });
  t.after(() => wrapper.destroy());
  wrapper.start();

  inner.isStreaming = true;
  sdkListener({ type: "agent_start" });
  sdkListener({ type: "agent_end" });
  assert.deepEqual(completed, []);

  inner.isStreaming = false;
  sdkListener({ type: "agent_settled" });
  assert.deepEqual(completed, ["session-1"]);
});

function startCompletionWrapper(t, prompt) {
  let sdkListener;
  const completed = [];
  const events = [];
  const inner = makePromptInner(prompt);
  inner.subscribe = (listener) => {
    sdkListener = listener;
    return () => {};
  };
  const wrapper = new AgentSessionWrapper(inner, {
    onAgentRunComplete: (sessionId) => completed.push(sessionId),
  });
  t.after(() => wrapper.destroy());
  wrapper.start();
  wrapper.onEvent((event) => events.push(event));
  return { inner, wrapper, completed, events, emit: (event) => sdkListener(event) };
}

test("an extension command that starts no run announces nothing (#1345)", async (t) => {
  // pi runs the command, or an input handler swallows the text, and reports
  // "handled" without a model call.
  const { wrapper, completed, events } = startCompletionWrapper(t, (_message, options) => {
    options.preflightResult("handled");
    return Promise.resolve();
  });

  await wrapper.send({ type: "prompt", message: "/ps-probe" });
  await nextTurn();
  await wrapper.send({ type: "prompt", message: "/ps-probe" });
  await nextTurn();

  assert.deepEqual(completed, []);
  // The page still ends the command's stage on prompt_done.
  assert.equal(events.filter((event) => event.type === "prompt_done").length, 2);
});

test("a run an extension command starts is announced once, when it settles", async (t) => {
  // pi.sendUserMessage() does not wait: the command is handled and its prompt
  // resolves before the run it asked for has started.
  const { inner, wrapper, completed, emit } = startCompletionWrapper(t, (_message, options) => {
    options.preflightResult("handled");
    return Promise.resolve();
  });

  await wrapper.send({ type: "prompt", message: "/review" });
  await nextTurn();
  assert.deepEqual(completed, []);

  inner.isStreaming = true;
  emit({ type: "agent_start" });
  emit({ type: "agent_end" });
  inner.isStreaming = false;
  emit({ type: "agent_settled" });
  assert.deepEqual(completed, ["session-1"]);
});

test("a run that leaves subagents at work announces only the run after their last report (#1434)", async (t) => {
  const previousRuns = globalThis.__piSubagentRuns;
  t.after(() => { globalThis.__piSubagentRuns = previousRuns; });
  const sdk = startCompletionWrapper(t, async (_message, options) => {
    options.preflightResult("started");
    sdk.inner.isStreaming = true;
    sdk.emit({ type: "agent_start" });
    // The run starts a background subagent and ends with "started, I'll report back".
    globalThis.__piSubagentRuns = new Map([["child", { run: { sessionId: "child", parentSessionId: "session-1" } }]]);
    sdk.emit({ type: "agent_end" });
    sdk.inner.isStreaming = false;
    sdk.emit({ type: "agent_settled" });
  });

  await sdk.wrapper.send({ type: "prompt", message: "explore in the background" });
  await nextTurn();
  assert.deepEqual(sdk.completed, []);
  // The page's chime and notification read the same: this end is not the task's.
  assert.equal(sdk.events.find((event) => event.type === "agent_settled").subagentsActive, true);
  assert.deepEqual(sdk.events.filter((event) => event.type === "prompt_done"), [{ type: "prompt_done", subagentsActive: true }]);

  // The child's report starts a run of the parent's (notifyParent(), triggerTurn) once it settled.
  globalThis.__piSubagentRuns = new Map();
  sdk.events.length = 0;
  sdk.inner.isStreaming = true;
  sdk.emit({ type: "agent_start" });
  sdk.emit({ type: "agent_end" });
  sdk.inner.isStreaming = false;
  sdk.emit({ type: "agent_settled" });
  assert.deepEqual(sdk.completed, ["session-1"]);
  assert.deepEqual(sdk.events.filter((event) => event.type === "agent_settled"), [{ type: "agent_settled" }]);
});

test("a run an extension command waits for is announced once, after the command", async (t) => {
  // The handler awaits its run, which settles before pi reports "handled".
  const sdk = startCompletionWrapper(t, async (_message, options) => {
    sdk.inner.isStreaming = true;
    sdk.emit({ type: "agent_start" });
    sdk.emit({ type: "agent_end" });
    sdk.inner.isStreaming = false;
    sdk.emit({ type: "agent_settled" });
    assert.deepEqual(sdk.completed, []);
    options.preflightResult("handled");
  });

  await sdk.wrapper.send({ type: "prompt", message: "/review" });
  await nextTurn();
  assert.deepEqual(sdk.completed, ["session-1"]);
});

test("a stopped run an extension command waits for stays stopped after the command", async (t) => {
  // pi reports "handled" after the run the handler waited for has settled.
  let stopRun = true;
  const sdk = startCompletionWrapper(t, async (message, options) => {
    if (message === "/review") {
      sdk.inner.isStreaming = true;
      sdk.emit({ type: "agent_start" });
      sdk.emit({ type: "agent_end" });
      sdk.inner.isStreaming = false;
      sdk.emit({ type: "agent_settled", aborted: stopRun });
    }
    options.preflightResult("handled");
  });
  const promptDone = () => sdk.events.filter((event) => event.type === "prompt_done").at(-1);

  await sdk.wrapper.send({ type: "prompt", message: "/review" });
  await nextTurn();
  assert.deepEqual(sdk.completed, []);
  assert.deepEqual(promptDone(), { type: "prompt_done", aborted: true });

  // A command with no run of its own does not report that earlier Stop.
  await sdk.wrapper.send({ type: "prompt", message: "/ps-probe" });
  await nextTurn();
  assert.deepEqual(promptDone(), { type: "prompt_done" });

  stopRun = false;
  await sdk.wrapper.send({ type: "prompt", message: "/review" });
  await nextTurn();
  assert.deepEqual(sdk.completed, ["session-1"]);
  assert.deepEqual(promptDone(), { type: "prompt_done" });
});

test("new event listeners receive an active tool's start, how long it has run, and its latest update", (t) => {
  let clock = 1_000;
  t.mock.method(performance, "now", () => clock);
  let sdkListener;
  const inner = makePromptInner(() => Promise.resolve());
  inner.subscribe = (listener) => {
    sdkListener = listener;
    return () => {};
  };

  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  wrapper.start();

  sdkListener({ type: "tool_execution_start", toolCallId: "tool-1", toolName: "bash" });
  sdkListener({ type: "tool_execution_update", toolCallId: "tool-1", toolName: "bash", partialResult: { content: [{ type: "text", text: "one" }] } });
  const latest = { type: "tool_execution_update", toolCallId: "tool-1", toolName: "bash", partialResult: { content: [{ type: "text", text: "one\ntwo" }] } };
  sdkListener(latest);
  clock = 38_400;

  const replayed = [];
  const unsubscribe = wrapper.onEvent((event) => replayed.push(event));
  assert.deepEqual(replayed, [
    { type: "tool_execution_start", toolCallId: "tool-1", toolName: "bash", elapsedMs: 37_400 },
    latest,
  ]);

  unsubscribe();
  sdkListener({ type: "tool_execution_end", toolCallId: "tool-1", toolName: "bash" });
  const afterEnd = [];
  wrapper.onEvent((event) => afterEnd.push(event));
  assert.deepEqual(afterEnd, []);
});

function startToolEventWrapper(t) {
  let sdkListener;
  const inner = makePromptInner(() => Promise.resolve());
  inner.subscribe = (listener) => {
    sdkListener = listener;
    return () => {};
  };
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  wrapper.start();
  // Each replayed start carries how long its call has run; the tests below compare the rest.
  const replay = () => {
    const replayed = [];
    wrapper.onEvent((event) => replayed.push(event))();
    return replayed.map((event) => {
      if (event.type !== "tool_execution_start") return event;
      assert.equal(typeof event.elapsedMs, "number");
      assert.ok(event.elapsedMs >= 0);
      const start = { ...event };
      delete start.elapsedMs;
      return start;
    });
  };
  return { emit: (event) => sdkListener(event), replay };
}

test("does not replay the nested calls of a running codemode script", (t) => {
  const { emit, replay } = startToolEventWrapper(t);
  const parentStart = { type: "tool_execution_start", toolCallId: "call-1", toolName: "codemode", args: { code: "" } };
  emit(parentStart);
  emit({ type: "tool_execution_start", toolCallId: "call-1/1", toolName: "read", args: {}, parentToolCallId: "call-1" });
  emit({ type: "tool_execution_update", toolCallId: "call-1/1", toolName: "read", args: {}, partialResult: {}, parentToolCallId: "call-1" });
  const snapshot = {
    type: "tool_execution_update",
    toolCallId: "call-1",
    toolName: "codemode",
    partialResult: { content: [], details: { calls: [{ id: "call-1/?", name: "read", status: "running" }] } },
  };
  emit(snapshot);
  emit({ type: "tool_execution_start", toolCallId: "call-1/2", toolName: "read", args: {}, parentToolCallId: "call-1" });

  assert.deepEqual(replay(), [parentStart, snapshot]);
});

test("a tool call's end also forgets calls recorded under its id", (t) => {
  const { emit, replay } = startToolEventWrapper(t);
  const other = { type: "tool_execution_start", toolCallId: "call-2", toolName: "bash", args: {} };
  emit({ type: "tool_execution_start", toolCallId: "call-1", toolName: "codemode", args: {} });
  // A nested call that reached the wrapper without its parent id.
  emit({ type: "tool_execution_start", toolCallId: "call-1/1", toolName: "read", args: {} });
  emit({ type: "tool_execution_start", toolCallId: "call-1/1/1", toolName: "read", args: {} });
  emit(other);
  emit({ type: "tool_execution_end", toolCallId: "call-1", toolName: "codemode", isError: false });

  assert.deepEqual(replay(), [other]);
});

test("tolerates a nested end after its parent ended", (t) => {
  const { emit, replay } = startToolEventWrapper(t);
  const other = { type: "tool_execution_start", toolCallId: "call-2", toolName: "bash", args: {} };
  emit({ type: "tool_execution_start", toolCallId: "call-1", toolName: "codemode", args: {} });
  emit(other);
  emit({ type: "tool_execution_end", toolCallId: "call-1", toolName: "codemode", isError: false });
  emit({ type: "tool_execution_end", toolCallId: "call-1/1", toolName: "read", isError: true, parentToolCallId: "call-1" });

  assert.deepEqual(replay(), [other]);
});

test("replays no tool call once the run has ended", (t) => {
  const { emit, replay } = startToolEventWrapper(t);
  emit({ type: "tool_execution_start", toolCallId: "call-1", toolName: "bash", args: {} });
  emit({ type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: {} });
  emit({ type: "agent_end", messages: [] });

  assert.deepEqual(replay(), []);
});

test("suppressed sessions do not emit completion notifications", (t) => {
  let sdkListener;
  const completed = [];
  const inner = makePromptInner(() => Promise.resolve());
  inner.subscribe = (listener) => {
    sdkListener = listener;
    return () => {};
  };

  const wrapper = new AgentSessionWrapper(inner, {
    onAgentRunComplete: (sessionId) => completed.push(sessionId),
    suppressCompletionNotifications: true,
  });
  t.after(() => wrapper.destroy());
  wrapper.start();

  inner.isStreaming = true;
  sdkListener({ type: "agent_start" });
  inner.isStreaming = false;
  sdkListener({ type: "agent_settled" });
  assert.deepEqual(completed, []);
});

test("prompt commands reject when SDK preflight fails", async (t) => {
  const inner = makePromptInner(() => Promise.reject(new Error("Authentication failed")));
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  const events = [];
  wrapper.onEvent((event) => events.push(event));

  await assert.rejects(
    wrapper.send({ type: "prompt", message: "hello" }),
    /Authentication failed/,
  );

  assert.equal(wrapper.isRunning(), false);
  assert.deepEqual(events, []);
});

test("accepted prompt failures still finish through the event stream", async (t) => {
  let failPrompt;
  const inner = makePromptInner((_message, options) => {
    options.preflightResult("started");
    return new Promise((_resolve, reject) => {
      failPrompt = () => reject(new Error("post-accept failure"));
    });
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  const events = [];
  wrapper.onEvent((event) => events.push(event));

  await wrapper.send({ type: "prompt", message: "hello" });
  failPrompt();
  await nextTurn();

  assert.deepEqual(events.map((event) => event.type), ["prompt_error", "prompt_done"]);
});

test("queued prompt commands forward their streaming behavior and acknowledge acceptance", async (t) => {
  let receivedOptions;
  const inner = makePromptInner((_message, options) => {
    receivedOptions = options;
    options.preflightResult("queued");
    return Promise.resolve();
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  const events = [];
  wrapper.onEvent((event) => events.push(event));

  await wrapper.send({
    type: "prompt",
    message: "next",
    streamingBehavior: "followUp",
  });
  await nextTurn();

  assert.equal(receivedOptions.streamingBehavior, "followUp");
  assert.equal(receivedOptions.source, "rpc");
  assert.equal(wrapper.isRunning(), false);
  assert.deepEqual(events, []);
});

test("an exact system prompt is reported by get_state without touching the SDK prompt state", async (t) => {
  // Since Pi 0.86 the SDK prompt state is a getter replayed from the transcript.
  // The exact prompt reaches the model through before_agent_start instead, so
  // the wrapper must never assign it, even around prompt preflight.
  const inner = makePromptInner((_message, options) => {
    options.preflightResult("started");
    return Promise.resolve();
  });
  Object.defineProperty(inner.agent.state, "systemPrompt", {
    get: () => "Pi structured sections",
    enumerable: true,
  });
  const wrapper = new AgentSessionWrapper(inner, {
    exactSystemPrompt: () => "context prompt",
    chatOnly: true,
  });
  t.after(() => wrapper.destroy());

  await wrapper.send({ type: "prompt", message: "hello" });
  await nextTurn();

  const state = await wrapper.send({ type: "get_state" });
  assert.equal(state.systemPrompt, "context prompt");
  assert.equal(inner.agent.state.systemPrompt, "Pi structured sections");
  assert.equal(inner.agent.prepareNextTurnWithContext, undefined);
});

test("prompt admission waits for the preceding preflight and keeps overlapping runs counted", async (t) => {
  let callCount = 0;
  let acceptFirst;
  let finishFirst;
  const inner = makePromptInner((_message, options) => {
    callCount += 1;
    if (callCount === 1) {
      return new Promise((resolve) => {
        acceptFirst = () => {
          inner.isStreaming = true;
          options.preflightResult("started");
        };
        finishFirst = () => {
          inner.isStreaming = false;
          resolve();
        };
      });
    }

    assert.equal(inner.isStreaming, true);
    options.preflightResult("started");
    return Promise.resolve();
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  const first = wrapper.send({ type: "prompt", message: "first" });
  await nextTurn();
  const queued = wrapper.send({
    type: "prompt",
    message: "queued",
    streamingBehavior: "followUp",
  });
  await nextTurn();

  assert.equal(callCount, 1);
  acceptFirst();
  await Promise.all([first, queued]);
  await nextTurn();

  assert.equal(callCount, 2);
  assert.equal((await wrapper.send({ type: "get_state" })).isPromptRunning, true);

  finishFirst();
  await nextTurn();

  assert.equal((await wrapper.send({ type: "get_state" })).isPromptRunning, false);
});

test("prompt admission continues after the preceding preflight rejects", async (t) => {
  let callCount = 0;
  let rejectFirst;
  const inner = makePromptInner((_message, options) => {
    callCount += 1;
    if (callCount === 1) {
      return new Promise((_resolve, reject) => {
        rejectFirst = () => reject(new Error("first rejected"));
      });
    }
    options.preflightResult("started");
    return Promise.resolve();
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  const firstRejected = assert.rejects(
    wrapper.send({ type: "prompt", message: "first" }),
    /first rejected/,
  );
  await nextTurn();
  const second = wrapper.send({ type: "prompt", message: "second" });
  await nextTurn();
  assert.equal(callCount, 1);

  rejectFirst();
  await Promise.all([firstRejected, second]);

  assert.equal(callCount, 2);
  assert.equal(wrapper.isRunning(), false);
});

test("a failing event listener cannot reject prompt completion", async (t) => {
  const originalConsoleError = console.error;
  t.after(() => {
    console.error = originalConsoleError;
  });
  console.error = () => {};

  const inner = makePromptInner((_message, options) => {
    options.preflightResult("started");
    return Promise.resolve();
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  const delivered = [];
  wrapper.onEvent(() => {
    throw new Error("listener failed");
  });
  wrapper.onEvent((event) => delivered.push(event.type));

  await wrapper.send({ type: "prompt", message: "hello" });
  await nextTurn();

  assert.deepEqual(delivered, ["prompt_done"]);
  assert.equal(wrapper.isRunning(), false);
});

test("session shutdown notifies extensions before disposing the SDK session", async () => {
  const calls = [];
  const inner = {
    isBashRunning: false,
    extensionRunner: {
      async emit(event) {
        calls.push(["emit", event]);
      },
    },
    dispose() {
      calls.push(["dispose"]);
    },
  };
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.onDestroy(() => calls.push(["destroy"]));

  await Promise.all([wrapper.shutdown(), wrapper.shutdown()]);

  assert.deepEqual(calls, [
    ["emit", { type: "session_shutdown", reason: "quit" }],
    ["dispose"],
    ["destroy"],
  ]);
  assert.equal(wrapper.isAlive(), false);
});

test("session shutdown still disposes the SDK session when an extension fails", async () => {
  const calls = [];
  const inner = {
    isBashRunning: false,
    extensionRunner: {
      async emit() {
        calls.push("emit");
        throw new Error("shutdown hook failed");
      },
    },
    dispose() {
      calls.push("dispose");
    },
  };
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.onDestroy(() => calls.push("destroy"));

  await assert.rejects(wrapper.shutdown(), /shutdown hook failed/);

  assert.deepEqual(calls, ["emit", "dispose", "destroy"]);
  assert.equal(wrapper.isAlive(), false);
});

test("destroy notifies event listeners so attached SSE streams can close", () => {
  const inner = {
    isBashRunning: false,
    extensionRunner: {},
    dispose() {},
  };
  const wrapper = new AgentSessionWrapper(inner);
  const events = [];
  wrapper.onEvent((event) => events.push(event.type));
  wrapper.destroy();
  assert.deepEqual(events, ["session_shutdown"]);
});

test("a listener that unsubscribes while handling an event does not hide it from the next one", () => {
  const inner = {
    isBashRunning: false,
    extensionRunner: {},
    dispose() {},
  };
  const wrapper = new AgentSessionWrapper(inner);
  const received = [];
  const stopFirst = wrapper.onEvent((event) => {
    received.push(["first", event.type]);
    stopFirst();
  });
  wrapper.onEvent((event) => received.push(["second", event.type]));
  wrapper.onEvent((event) => received.push(["third", event.type]));

  wrapper.destroy();

  assert.deepEqual(received, [
    ["first", "session_shutdown"],
    ["second", "session_shutdown"],
    ["third", "session_shutdown"],
  ]);
});

test("direct destruction disposes the SDK session before unregistering the wrapper", () => {
  const calls = [];
  const inner = {
    isBashRunning: false,
    extensionRunner: {},
    dispose() {
      calls.push("dispose");
    },
  };
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.onDestroy(() => calls.push("destroy"));

  wrapper.destroy();
  wrapper.destroy();

  assert.deepEqual(calls, ["dispose", "destroy"]);
  assert.equal(wrapper.isAlive(), false);
});

test("direct destruction emits session_shutdown before dispose when extensions are present", async () => {
  const calls = [];
  const inner = {
    isBashRunning: false,
    extensionRunner: {
      async emit(event) {
        calls.push(["emit", event]);
      },
    },
    dispose() {
      calls.push(["dispose"]);
    },
  };
  const wrapper = new AgentSessionWrapper(inner);
  wrapper.onDestroy(() => calls.push(["destroy"]));

  wrapper.destroy();
  wrapper.destroy();

  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, [
    ["emit", { type: "session_shutdown", reason: "quit" }],
    ["dispose"],
    ["destroy"],
  ]);
  assert.equal(wrapper.isAlive(), false);
});

test("direct destruction still disposes when session_shutdown throws synchronously", async (t) => {
  t.mock.method(console, "error", () => {});
  const calls = [];
  const inner = {
    isBashRunning: false,
    extensionRunner: {
      emit() {
        throw new Error("shutdown hook failed");
      },
    },
    dispose() {
      calls.push("dispose");
    },
  };
  const wrapper = new AgentSessionWrapper(inner);

  wrapper.destroy();
  await nextTurn();

  assert.deepEqual(calls, ["dispose"]);
  assert.equal(wrapper.isAlive(), false);
});

test("idle timer preserves extension-owned session work until it becomes inactive", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  let active = true;
  const inner = makePromptInner(() => Promise.resolve());
  inner.subscribe = () => () => {};
  inner.extensionRunner = {
    async emit(event) {
      calls.push(["emit", event]);
    },
  };
  inner.dispose = () => calls.push(["dispose"]);
  const release = registerSessionLivenessProvider({
    name: "test-extension",
    sessionId: "session-1",
    isActive: () => active,
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(release);
  t.after(() => wrapper.destroy());
  wrapper.start();

  t.mock.timers.tick(10 * 60 * 1000);
  await nextTurn();
  assert.equal(wrapper.isAlive(), true);
  assert.deepEqual(calls, []);

  active = false;
  t.mock.timers.tick(10 * 60 * 1000);
  await nextTurn();
  assert.equal(wrapper.isAlive(), false);
  assert.deepEqual(calls, [
    ["emit", { type: "session_shutdown", reason: "quit" }],
    ["dispose"],
  ]);
});

test("idle timer preserves active work but reaps a run stuck after Stop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  let resolveAbort;
  const inner = makePromptInner(() => Promise.resolve());
  inner.isStreaming = true;
  inner.subscribe = () => () => {};
  inner.abort = () => {
    calls.push(["abort"]);
    return new Promise((resolve) => { resolveAbort = resolve; });
  };
  inner.extensionRunner = {
    async emit(event) {
      calls.push(["emit", event]);
    },
  };
  inner.dispose = () => calls.push(["dispose"]);
  const release = registerSessionLivenessProvider({
    name: "test-extension",
    sessionId: "session-1",
    isActive: () => true,
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(release);
  t.after(() => wrapper.destroy());
  wrapper.start();

  t.mock.timers.tick(10 * 60 * 1000);
  await nextTurn();
  assert.equal(wrapper.isAlive(), true);
  assert.deepEqual(calls, []);

  const stopping = wrapper.send({ type: "abort" });
  await nextTurn();
  await wrapper.send({ type: "get_state" });
  t.mock.timers.tick(10 * 60 * 1000);
  await nextTurn();

  assert.equal(wrapper.isAlive(), false);
  assert.deepEqual(calls, [
    ["abort"],
    ["emit", { type: "session_shutdown", reason: "quit" }],
    ["dispose"],
  ]);

  inner.isStreaming = false;
  resolveAbort();
  await stopping;
});

test("direct bash commands use sanitized project operations with current shell settings", async (t) => {
  let received;
  let shellPath = "/bin/bash";
  const inner = {
    isBashRunning: false,
    isStreaming: false,
    isCompacting: false,
    extensionRunner: {},
    settingsManager: {
      getShellPath: () => shellPath,
    },
    sessionManager: {
      getCwd: () => process.cwd(),
      getSessionFile: () => undefined,
    },
    agent: { state: {} },
    getContextUsage: () => null,
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    clearQueue: () => ({ steering: [], followUp: [] }),
    executeBash: async (command, _onChunk, options) => {
      received = { command, options };
      return { output: "", exitCode: 0 };
    },
    dispose() {},
  };
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  shellPath = "/custom/bash";
  await wrapper.send({
    type: "bash",
    command: "echo ready",
    excludeFromContext: true,
  });

  assert.equal(received.command, "echo ready");
  assert.equal(received.options.excludeFromContext, true);
  assert.equal(typeof received.options.operations.exec, "function");
});

test("startup issues reach every stream the session opens, under the same ids", (t) => {
  const inner = makePromptInner(() => Promise.resolve());
  inner.abortBash = () => {};
  const wrapper = new AgentSessionWrapper(inner, {
    startupIssues: [{ type: "error", message: "Failed to load extension: /ext/a.js: boom" }],
  });
  t.after(() => wrapper.destroy());
  // As the session starts (extensions not bound yet), a session_start handler throws.
  wrapper.emit({ type: "extension_error", extensionPath: "/ext/b.js", event: "session_start", error: "b failed" });
  // A run's error nobody watched is not kept for later streams.
  wrapper.emit({ type: "extension_error", extensionPath: "/ext/b.js", event: "turn_start", error: "turn failed" });

  const heard = () => {
    const events = [];
    const stop = wrapper.onEvent((event) => events.push(event));
    stop();
    return events;
  };
  const first = heard();
  assert.deepEqual(first.map((event) => [event.method, event.notifyType, event.message]), [
    ["notify", "error", "Failed to load extension: /ext/a.js: boom"],
    ["notify", "error", "Extension \"/ext/b.js\" error: b failed"],
  ]);
  const second = heard();
  assert.deepEqual(second.map((event) => event.id), first.map((event) => event.id));

  // Found once the wrapper exists: told to the streams open now, kept for the later ones.
  const live = [];
  wrapper.onEvent((event) => live.push(event));
  live.length = 0;
  wrapper.addStartupIssue({ type: "warning", message: "Could not restore model bridge/x. Using local/y" });
  assert.deepEqual(live.map((event) => event.message), ["Could not restore model bridge/x. Using local/y"]);
  assert.equal(heard().at(-1).id, live[0].id);
});

test("an extension's notify as the session starts reaches every stream, as pi's TUI shows it then", (t) => {
  const inner = makePromptInner(() => Promise.resolve());
  inner.abortBash = () => {};
  const wrapper = new AgentSessionWrapper(inner, {
    startupIssues: [{ type: "error", message: "Failed to load extension: /ext/a.js: boom" }],
  });
  t.after(() => wrapper.destroy());
  const hint = { type: "extension_ui_request", id: "hint-1", method: "notify", notifyType: "info", message: "Try /ask-user-demo" };
  // Emitted by a session_start handler, before any page subscribed.
  wrapper.emit(hint);

  const heard = () => {
    const events = [];
    const stop = wrapper.onEvent((event) => events.push(event));
    stop();
    return events;
  };
  assert.deepEqual(heard().map((event) => event.message), ["Failed to load extension: /ext/a.js: boom", "Try /ask-user-demo"]);
  assert.deepEqual(heard().filter((event) => event.id === "hint-1").length, 1);
});

test("a subagent's or side chat's wrapper keeps no startup notices", (t) => {
  const inner = makePromptInner(() => Promise.resolve());
  inner.abortBash = () => {};
  const wrapper = new AgentSessionWrapper(inner, { sideChat: true });
  t.after(() => wrapper.destroy());
  wrapper.emit({ type: "extension_error", extensionPath: "/ext/b.js", event: "session_start", error: "b failed" });
  wrapper.addStartupIssue({ type: "warning", message: "Could not restore model bridge/x" });
  const events = [];
  wrapper.onEvent((event) => events.push(event));
  assert.deepEqual(events, []);
});

function makeBashInner(extensionRunner) {
  const calls = [];
  const inner = {
    isBashRunning: false,
    isStreaming: false,
    isCompacting: false,
    extensionRunner,
    settingsManager: { getShellPath: () => "/bin/bash" },
    sessionManager: { getCwd: () => "/project", getSessionFile: () => undefined },
    agent: { state: {} },
    getContextUsage: () => null,
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    clearQueue: () => ({ steering: [], followUp: [] }),
    executeBash: async (command, _onChunk, options) => {
      calls.push(["executeBash", command, options]);
      return { output: "local", exitCode: 0 };
    },
    recordBashResult: (command, result, options) => calls.push(["recordBashResult", command, result, options]),
    dispose() {},
  };
  return { inner, calls };
}

test("a ! command sent while a prompt waits for its admission is refused: the prompt has arrived", async (t) => {
  const { inner, calls } = makeBashInner({});
  // A prompt refuses a folder that is gone.
  inner.sessionManager.getCwd = () => "/tmp";
  inner.prompt = () => Promise.resolve();
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  // An earlier prompt still holds the admission.
  let admit;
  wrapper.promptAdmissionTail = new Promise((resolve) => { admit = resolve; });
  const prompt = wrapper.send({ type: "prompt", message: "hello" }).catch(() => {});
  await nextTurn();

  await assert.rejects(wrapper.send({ type: "bash", command: "ls" }), /Cannot run a shell command while the session is busy/);
  assert.deepEqual(calls, [], "the command never ran");
  admit();
  await prompt;
});

test("a user_bash handler's result is recorded instead of running the command, as in pi's TUI", async (t) => {
  const events = [];
  const { inner, calls } = makeBashInner({
    emitUserBash: async (event) => {
      events.push(event);
      return { result: { output: "from sandbox", exitCode: 0 } };
    },
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  const result = await wrapper.send({ type: "bash", command: "ls", excludeFromContext: true });

  assert.deepEqual(events, [{ type: "user_bash", command: "ls", excludeFromContext: true, cwd: "/project" }]);
  assert.deepEqual(result, { output: "from sandbox", exitCode: 0 });
  assert.deepEqual(calls, [["recordBashResult", "ls", { output: "from sandbox", exitCode: 0 }, { excludeFromContext: true }]]);
});

test("a ! command's spilled output stays readable while pi holds its result beside a run", async (t) => {
  const { inner } = makeBashInner({});
  inner.isStreaming = true;
  inner.executeBash = async () => ({ output: "tail", exitCode: 0, truncated: true, fullOutputPath: "/tmp/pi-bash-1.log" });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  await wrapper.send({ type: "bash", command: "seq 3000" });

  assert.equal(wrapper.hasBashOutputPath("/tmp/pi-bash-1.log"), true);
  assert.equal(wrapper.hasBashOutputPath("/tmp/pi-bash-2.log"), false);
});

test("a user_bash handler's operations run the command as pi hands them over, with no host environment", async (t) => {
  const operations = { exec: async () => ({ exitCode: 0 }) };
  const { inner, calls } = makeBashInner({ emitUserBash: async () => ({ operations }) });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  await wrapper.send({ type: "bash", command: "ls" });

  const [[name, command, options]] = calls;
  assert.equal(name, "executeBash");
  assert.equal(command, "ls");
  assert.equal(options.excludeFromContext, false);
  // pi calls exec() without `env`; a wrapper would fill in the host's (a sandbox's secrets).
  assert.equal(options.operations, operations);
});

test("a user_bash handler that throws runs nothing, and the session counts as busy meanwhile", async (t) => {
  let release;
  const { inner, calls } = makeBashInner({
    emitUserBash: () => new Promise((_resolve, reject) => { release = () => reject(new Error("hook failed")); }),
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  const running = wrapper.send({ type: "bash", command: "ls" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(wrapper.isRunning(), true);
  await assert.rejects(wrapper.send({ type: "bash", command: "pwd" }), /busy/);
  release();
  // The runner reported it as extension_error: the refusal says so, for one notice.
  await assert.rejects(running, { message: "hook failed", code: "extension_reported" });
  assert.equal(wrapper.isRunning(), false);
  assert.deepEqual(calls, []);
});

test("a ! command may run beside a streaming run, as in pi's TUI, but not beside a compaction", async (t) => {
  const { inner, calls } = makeBashInner({});
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());

  inner.isStreaming = true;
  await wrapper.send({ type: "bash", command: "git status" });
  assert.equal(calls[0][0], "executeBash");

  inner.isStreaming = false;
  inner.isCompacting = true;
  await assert.rejects(wrapper.send({ type: "bash", command: "ls" }), /busy/);
  inner.isCompacting = false;
  inner.isBashRunning = true;
  await assert.rejects(wrapper.send({ type: "bash", command: "ls" }), /busy/);
  inner.isBashRunning = false;
});

test("a steer joins a run beside a ! command; a prompt that would start a run still waits for it", async (t) => {
  const prompts = [];
  const inner = makePromptInner(async (text, options) => { prompts.push([text, options?.streamingBehavior]); });
  inner.isBashRunning = true;
  inner.abortBash = () => {};
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => { inner.isBashRunning = false; wrapper.destroy(); });

  await assert.rejects(wrapper.send({ type: "prompt", message: "hi" }), /shell command is running/);
  inner.isStreaming = true;
  await wrapper.send({ type: "prompt", message: "also check the tests", streamingBehavior: "steer" });
  assert.deepEqual(prompts.map(([text]) => text), ["also check the tests"]);
  inner.isStreaming = false;
});

test("a running ! command's output reaches the page as throttled tail snapshots, not per chunk", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish;
  const { inner } = makeBashInner({});
  inner.executeBash = (_command, onChunk) => new Promise((resolve) => {
    onChunk("line 1\n");
    onChunk("line 2\n");
    finish = () => { onChunk("line 3\n"); resolve({ output: "line 1\nline 2\nline 3\n", exitCode: 0 }); };
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  const events = [];
  wrapper.onEvent((event) => events.push(event));

  const running = wrapper.send({ type: "bash", command: "seq" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events.filter((event) => event.type === "bash_output"), []);
  t.mock.timers.tick(150);
  assert.deepEqual(events.filter((event) => event.type === "bash_output").map((event) => [event.command, event.output]), [["seq", "line 1\nline 2"]]);
  finish();
  await running;
  t.mock.timers.tick(1000);
  // The result takes over: no snapshot after the command ended.
  assert.equal(events.filter((event) => event.type === "bash_output").length, 1);
});

test("a running ! command's snapshots carry the lines the page shows, not the whole tail", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { liveOutputPreview } = await jiti.import("./message-display.ts");
  const line = (i) => `[${i}/900] compiled packages/app/src/module-${i}.ts in ${i % 90} ms\n`;
  let print;
  let finish;
  const { inner } = makeBashInner({});
  inner.executeBash = (_command, onChunk) => new Promise((resolve) => {
    print = onChunk;
    finish = () => resolve({ output: "", exitCode: 0 });
  });
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => wrapper.destroy());
  const events = [];
  wrapper.onEvent((event) => { if (event.type === "bash_output") events.push(event); });

  const running = wrapper.send({ type: "bash", command: "npm run build" });
  await new Promise((resolve) => setImmediate(resolve));
  let all = "";
  for (let i = 0; i < 900; i += 1) {
    all += line(i);
    print(line(i));
    if (i % 9 === 8) t.mock.timers.tick(150);
  }
  assert.equal(events.length, 100);
  // What the page draws is what it drew from the whole tail.
  assert.equal(liveOutputPreview(events.at(-1).output), liveOutputPreview(all));
  assert.equal(events.at(-1).output.split("\n").length, 20);
  const bytes = events.reduce((sum, event) => sum + JSON.stringify(event).length, 0);
  assert.ok(bytes < 150_000, `${bytes} bytes`);

  // A screenful of blank lines, and a line longer than the tail.
  print("\n".repeat(40));
  t.mock.timers.tick(150);
  assert.equal(events.at(-1).output, liveOutputPreview(all));
  print("x".repeat(20_000));
  t.mock.timers.tick(150);
  assert.equal(events.at(-1).output, "x".repeat(16 * 1024));
  finish();
  await running;
});

test("Stop beside a ! command stops the run only: the command keeps the normal idle timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  let finishBash;
  const { inner } = makeBashInner({});
  inner.isStreaming = true;
  inner.subscribe = () => () => {};
  inner.executeBash = () => {
    inner.isBashRunning = true;
    return new Promise((resolve) => {
      finishBash = () => { inner.isBashRunning = false; resolve({ output: "", cancelled: true }); };
    });
  };
  // A command that ignores its abort, so only the forced shutdown can end it.
  inner.abortBash = () => calls.push("abortBash");
  // pi's abort() stops the run, never the command.
  inner.abort = async () => { calls.push("abort"); inner.isStreaming = false; };
  inner.dispose = () => calls.push("dispose");
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => { finishBash?.(); wrapper.destroy(); });
  wrapper.start();

  void wrapper.send({ type: "bash", command: "sleep 900" });
  await nextTurn();
  await wrapper.send({ type: "abort" });
  for (let lease = 0; lease < 3; lease++) {
    t.mock.timers.tick(9 * 60 * 1000);
    wrapper.renewIdleTimer();
    await nextTurn();
  }
  assert.equal(wrapper.isAlive(), true, "leases keep a healthy command's session");
  assert.deepEqual(calls, ["abort"]);

  // Stopping the command itself still reaps one that never ends, leases or not.
  await wrapper.send({ type: "abort_bash" });
  t.mock.timers.tick(9 * 60 * 1000);
  wrapper.renewIdleTimer();
  t.mock.timers.tick(60 * 1000);
  await nextTurn();
  assert.equal(wrapper.isAlive(), false);
  assert.deepEqual(calls.slice(0, 2), ["abort", "abortBash"]);
});

test("a ! command sent right after a prompt that waits on the extensions is refused, not the prompt", async (t) => {
  const calls = [];
  let finishBinding;
  const { inner } = makeBashInner({});
  inner.bindExtensions = () => new Promise((resolve) => { finishBinding = resolve; });
  inner.sessionManager.getCwd = () => process.cwd();
  inner.systemPrompt = "";
  inner.prompt = async (text, options) => {
    calls.push(["prompt", text]);
    options?.preflightResult?.();
    inner.isStreaming = true;
  };
  const wrapper = new AgentSessionWrapper(inner);
  t.after(() => { inner.isStreaming = false; wrapper.destroy(); });
  wrapper.beginExtensionBinding();

  const prompt = wrapper.send({ type: "prompt", message: "hi" });
  await nextTurn();
  await assert.rejects(wrapper.send({ type: "bash", command: "git status" }), /busy/);
  finishBinding();
  await prompt;
  assert.deepEqual(calls, [["prompt", "hi"]]);
  // Once it streams, a command may run beside it.
  await wrapper.send({ type: "bash", command: "git status" });
});
