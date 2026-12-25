import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { jiti, refusal, renderHook, renderSession, settle } from "./__fixtures__/agent-session-harness.mjs";

// useSessionModels loads the folder's model list on mount, and again for each
// modelsRefreshKey, retrying a failed load after 2, 5 and 10 seconds. The hook is
// rendered on the hook shim against a stub `fetch`, with mocked timers for the waits.

const { useSessionModels } = await jiti.import("../useSessionModels.ts");

// useSessionModels' MODELS_RETRY_DELAYS_MS.
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000];

async function setup(t, fetchImpl, { initialChoices = null, sessionId = null } = {}) {
  const savedFetch = globalThis.fetch;
  mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  globalThis.fetch = async (url, init) => { attempts++; return fetchImpl(url, init); };
  let props = {
    isNew: true,
    session: null,
    newSessionCwd: "/project",
    context: undefined,
    initialChoices,
    modelsRefreshKey: 0,
    onNewSessionChoicesChange: undefined,
    addNotice() {},
    sessionIdRef: { current: sessionId },
    ensuringNewSessionRef: { current: null },
    agentRunningRef: { current: false },
    bashRunningRef: { current: false },
    sessionHookMountedRef: { current: true },
    loadSessionRef: { current: async () => null },
  };
  const hook = renderHook(useSessionModels, props);
  let tornDown = false;
  const teardown = async () => {
    if (tornDown) return;
    tornDown = true;
    hook.unmount();
    mock.timers.reset();
    await settle();
    globalThis.fetch = savedFetch;
  };
  t.after(teardown);
  const step = async () => { await settle(); hook.flush(); };
  const tick = async (ms) => { mock.timers.tick(ms); await step(); };
  // A new modelsRefreshKey: the load under way is cancelled and another starts.
  const refresh = () => { props = { ...props, modelsRefreshKey: props.modelsRefreshKey + 1 }; hook.rerender(props); };
  await step();
  return { hook, step, tick, refresh, teardown, attempts: () => attempts, result: () => hook.result };
}

/** Waits out each retry delay: no attempt a moment before it ends, the next one once it has. */
async function retries(state, delays, check) {
  for (const ms of delays) {
    const before = state.attempts();
    await state.tick(ms - 1);
    assert.equal(state.attempts(), before, `nothing before ${ms} ms`);
    await state.tick(1);
    assert.equal(state.attempts(), before + 1, `the next attempt after ${ms} ms`);
    check?.(state.attempts());
  }
}

/** A load that never answers: it ends once its request is cancelled. */
const unanswered = (_url, { signal }) => new Promise((_resolve, reject) => {
  signal.addEventListener("abort", () => reject(signal.reason), { once: true });
});

test("model-load failures stay visible through bounded retries and clear on recovery", async (t) => {
  for (const [fetchImpl, expected] of [
    [async () => { throw new TypeError("Failed to fetch"); }, "Failed to fetch"],
    [async () => Response.json({ error: "Access denied" }, { status: 403 }), "Access denied"],
    [async () => new Response("Unavailable", { status: 503 }), "Failed to load models (HTTP 503)"],
    [async () => ({ ok: true, json: async () => { throw new SyntaxError("Invalid JSON"); } }), "Invalid JSON"],
  ]) {
    const state = await setup(t, fetchImpl);
    const shown = () => {
      assert.equal(state.result().modelError, expected);
      assert.equal(state.result().modelsMissingCwd, null);
    };
    assert.equal(state.attempts(), 1);
    shown();
    await retries(state, RETRY_DELAYS_MS, shown);
    await state.tick(60_000);
    assert.equal(state.attempts(), 4, "three retries, then no more");
    await state.teardown();
  }

  let attempts = 0;
  const recovered = await setup(t, async () => {
    if (++attempts === 1) throw new TypeError("Failed to fetch");
    return Response.json({
      models: { "custom:test": "Test" },
      modelList: [{ provider: "custom", id: "test", name: "Test" }],
      defaultModel: { provider: "custom", modelId: "test" },
      thinkingLevelPins: { "custom/test": "high" },
    });
  });
  assert.equal(recovered.result().modelError, "Failed to fetch");
  await retries(recovered, [2_000]);
  await recovered.tick(60_000);
  assert.equal(attempts, 2);
  assert.equal(recovered.result().modelError, null);
  assert.equal(recovered.result().modelList[0].id, "test");
  assert.equal(recovered.result().newSessionDefaultModel.modelId, "test");
  assert.equal(recovered.result().displayThinkingLevel, "high");
});

test("a folder that no longer exists is reported as such, not as a model error (#1422)", async (t) => {
  let attempts = 0;
  const state = await setup(t, async () => {
    if (++attempts <= 2) {
      return Response.json({ error: "Directory does not exist: /old/app", reason: "cwd-missing", cwd: "/old/app" }, { status: 400 });
    }
    return Response.json({ models: {}, modelList: [] });
  });
  const shown = () => [state.result().modelsMissingCwd, state.result().modelError];
  assert.deepEqual(shown(), ["/old/app", null]);
  await retries(state, [2_000]);
  assert.deepEqual(shown(), ["/old/app", null]);
  await retries(state, [5_000]);
  assert.equal(attempts, 3);
  assert.deepEqual(shown(), [null, null]);
});

test("a model load that succeeds never clears the folder a refused prompt reported (#1422)", async (t) => {
  t.mock.method(console, "error", () => {});
  // A load answered from a removed worktree's main repo succeeds while the folder
  // is still gone: the composer keeps naming it.
  const session = await renderSession(t, {
    server: {
      commands: {
        prompt: () => refusal("Directory does not exist: /old/app", 409, { reason: "cwd-missing", cwd: "/old/app", code: "prompt_rejected", accepted: false }),
      },
    },
  });
  await session.hook.result.handleSend("hello");
  await session.step();
  assert.equal(session.hook.result.missingCwd, "/old/app");
  const loads = () => session.requests.filter((request) => request.url.startsWith("/api/models")).length;
  const before = loads();
  session.rerender({ modelsRefreshKey: 1 });
  await session.step();
  assert.equal(loads(), before + 1);
  assert.equal(session.hook.result.modelError, null);
  assert.equal(session.hook.result.missingCwd, "/old/app");
});

test("cancelling model loads prevents state writes and further retries", async (t) => {
  // A read under way when the load is cancelled: its answer (or its error) is dropped.
  for (const status of [200, 403]) {
    let reading;
    let calls = 0;
    const read = new Promise((resolve) => { reading = resolve; });
    const state = await setup(t, async (url, init) => {
      if (++calls > 1) return unanswered(url, init);
      return {
        ok: status === 200, status,
        json: () => new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
          reading();
        }),
      };
    });
    await read;
    state.refresh();
    await state.step();
    await state.tick(60_000);
    assert.equal(state.result().modelError, null, String(status));
    assert.equal(state.result().modelsMissingCwd, null, String(status));
    assert.equal(state.attempts(), 2, "only the new load's request, no retry of the cancelled one");
    await state.teardown();
  }

  // An answer that lands just as the load is cancelled.
  let answer;
  const answered = new Promise((resolve) => { answer = resolve; });
  let lateCalls = 0;
  const late = await setup(t, async (url, init) => {
    if (++lateCalls > 1) return unanswered(url, init);
    return { ok: true, json: () => answered.then((cancel) => {
      cancel();
      assert.equal(init.signal.aborted, true);
      return { models: { "custom:test": "Test" }, modelList: [{ provider: "custom", id: "test", name: "Test" }] };
    }) };
  });
  answer(late.refresh);
  await late.step();
  assert.equal(lateCalls, 2);
  assert.deepEqual(late.result().modelList, []);
  assert.deepEqual(late.result().modelNames, {});
  assert.equal(late.result().modelError, null);
  await late.teardown();

  // A retry waiting out its delay when the load is cancelled.
  const waiting = await setup(t, async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(waiting.attempts(), 1);
  waiting.hook.unmount();
  await waiting.tick(60_000);
  assert.equal(waiting.attempts(), 1);
});

test("a picked model the folder offers keeps its pinned reasoning level; one it does not list goes back to automatic", async (t) => {
  const catalog = {
    models: { "custom:test": "Test", "custom:fast": "Fast" },
    modelList: [{ provider: "custom", id: "test", name: "Test" }, { provider: "custom", id: "fast", name: "Fast" }],
    defaultModel: { provider: "custom", modelId: "test" },
    thinkingLevelPins: { "custom/test": "high", "custom/fast": "low" },
  };
  // Carried over from the composer this one replaced, and offered here.
  const fast = { provider: "custom", modelId: "fast" };
  const offered = await setup(t, async () => Response.json(catalog), { initialChoices: { model: fast, thinkingLevel: null } });
  assert.equal(offered.result().newSessionModelOverrideRef.current, fast);
  assert.equal(offered.result().newSessionModel, fast);
  assert.equal(offered.result().displayThinkingLevel, "low");
  await offered.teardown();

  // A model another project scoped in that this one does not list.
  const missing = await setup(t, async () => Response.json(catalog), { initialChoices: { model: { provider: "other", modelId: "gone" }, thinkingLevel: null } });
  assert.equal(missing.result().newSessionModelOverrideRef.current, null);
  assert.equal(missing.result().newSessionModel, null);
  assert.equal(missing.result().displayThinkingLevel, "high");
  await missing.teardown();

  // A failed load answers 200 with no models (withSafeModelLoadFailure): nothing to compare with, the pick stays.
  const failed = await setup(t, async () => Response.json({ models: {}, modelList: [], defaultModel: null, modelError: "Models could not be loaded" }), { initialChoices: { model: fast, thinkingLevel: null } });
  assert.equal(failed.result().newSessionModelOverrideRef.current, fast);
  assert.equal(failed.result().newSessionModel, fast);
  await failed.teardown();

  // Once the session exists it keeps whatever it was started with.
  const started = await setup(t, async () => Response.json(catalog), { initialChoices: { model: { provider: "other", modelId: "gone" }, thinkingLevel: null }, sessionId: "live" });
  assert.deepEqual(started.result().newSessionModelOverrideRef.current, { provider: "other", modelId: "gone" });
});

test("a fresh composer shows the reasoning level a model will start on, not one it does not offer (#1986)", async (t) => {
  // models.json maps medium (and minimal) to null: pi starts the model on the next level up.
  const state = await setup(t, async () => Response.json({
    modelList: [
      { provider: "local", id: "plain", name: "Plain", thinkingLevels: ["off", "minimal", "low", "medium", "high"] },
      { provider: "local", id: "qwen", name: "Qwen", thinkingLevels: ["off", "low", "high", "xhigh"], thinkingLevelMap: { medium: null } },
    ],
    defaultModel: { provider: "local", modelId: "qwen" },
    defaultThinkingLevel: "medium",
  }));
  assert.deepEqual(state.result().modelNames, { "local:plain": "Plain", "local:qwen": "Qwen" });
  assert.deepEqual(state.result().modelThinkingLevelMaps, { "local:qwen": { medium: null } });
  assert.equal(state.result().displayThinkingLevel, "high", "the default model");

  await state.result().handleModelChange("local", "plain");
  await state.step();
  assert.equal(state.result().displayThinkingLevel, "medium");
  await state.result().handleModelChange("local", "qwen");
  await state.step();
  assert.equal(state.result().displayThinkingLevel, "high", "a model switched to");

  // A level picked on another model is sent as picked; pi moves it the same way.
  await state.result().handleModelChange("local", "plain");
  await state.result().handleThinkingLevelChange("minimal");
  await state.step();
  assert.equal(state.result().displayThinkingLevel, "minimal");
  await state.result().handleModelChange("local", "qwen");
  await state.step();
  assert.equal(state.result().displayThinkingLevel, "low");
  assert.equal(state.result().thinkingLevelOverrideRef.current, "minimal");
});

test("a session started behind a fresh composer keeps the picked level across a model switch (#1986)", async (t) => {
  const levels = {
    "local:plain": ["off", "minimal", "low", "medium", "high"],
    "local:qwen": ["off", "low", "high", "xhigh"],
    "local:other": ["off", "low", "medium", "high"],
  };
  // pi's session: set_model takes the default level (no per-model level here) and clamps it,
  // set_thinking_level clamps the level asked for.
  const clamp = (model, level) => {
    const order = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
    const supported = levels[model];
    const at = order.indexOf(level);
    return order.slice(at).find((item) => supported.includes(item))
      ?? order.slice(0, at).reverse().find((item) => supported.includes(item)) ?? "off";
  };
  const pi = { model: "local:plain", level: "medium" };
  const commands = [];
  const state = await setup(t, async (url, init) => {
    if (url.startsWith("/api/models")) {
      return Response.json({
        modelList: ["plain", "qwen", "other"].map((id) => ({ provider: "local", id, name: id, thinkingLevels: levels[`local:${id}`] })),
        defaultModel: { provider: "local", modelId: "plain" },
        defaultThinkingLevel: "medium",
        thinkingLevelPins: { "local/qwen": "xhigh" },
      });
    }
    if (url === "/api/agent/sid?systemPrompt=0") {
      return Response.json({ state: { model: { provider: "local", id: pi.model.split(":")[1] }, thinkingLevel: pi.level } });
    }
    if (url === "/api/agent/sid" && init?.method === "POST") {
      const command = JSON.parse(init.body);
      commands.push(command.type === "set_model" ? `set_model ${command.modelId}` : `${command.type} ${command.level}`);
      if (command.type === "set_model") {
        pi.model = `${command.provider}:${command.modelId}`;
        pi.level = clamp(pi.model, "medium");
      }
      if (command.type === "set_thinking_level") pi.level = clamp(pi.model, command.level);
      return Response.json({ success: true, data: null });
    }
    throw new Error(`unexpected ${url}`);
  }, { sessionId: "sid" });

  // A pick, then a switch: pi runs the pick on the new model, as a start would.
  await state.result().handleThinkingLevelChange("low");
  await state.result().handleModelChange("local", "other");
  await state.step();
  assert.deepEqual(commands, ["set_thinking_level low", "set_model other", "set_thinking_level low"]);
  assert.equal(pi.level, "low");
  assert.equal(state.result().displayThinkingLevel, "low");

  // No pick: a model's enabledModels pin is the level it starts on.
  await state.result().handleThinkingLevelChange("auto");
  commands.length = 0;
  await state.result().handleModelChange("local", "qwen");
  await state.step();
  assert.deepEqual(commands, ["set_model qwen", "set_thinking_level xhigh"]);
  assert.equal(pi.level, "xhigh");
  assert.equal(state.result().displayThinkingLevel, "xhigh");

  // Neither: the composer shows the level pi took.
  commands.length = 0;
  await state.result().handleModelChange("local", "other");
  await state.step();
  assert.deepEqual(commands, ["set_model other"]);
  assert.equal(pi.level, "medium");
  assert.equal(state.result().displayThinkingLevel, "medium");
});

test("a level picked while a started session's model switch is in flight, or back to automatic, is the level pi runs (#1986)", async (t) => {
  const levels = { "local:plain": ["off", "minimal", "low", "medium", "high"], "local:other": ["off", "low", "medium", "high"] };
  // pi's session: set_model takes the default level (no per-model level here); its answer can wait.
  const pi = { model: "local:plain", level: "medium" };
  let holdSetModel = null;
  const state = await setup(t, async (url, init) => {
    if (url.startsWith("/api/models")) {
      return Response.json({
        modelList: ["plain", "other"].map((id) => ({ provider: "local", id, name: id, thinkingLevels: levels[`local:${id}`] })),
        defaultModel: { provider: "local", modelId: "plain" },
        defaultThinkingLevel: "medium",
      });
    }
    if (url === "/api/agent/sid?systemPrompt=0") {
      return Response.json({ state: { model: { provider: "local", id: pi.model.split(":")[1] }, thinkingLevel: pi.level } });
    }
    if (url === "/api/agent/sid" && init?.method === "POST") {
      const command = JSON.parse(init.body);
      if (command.type === "set_model") {
        if (holdSetModel) await holdSetModel;
        pi.model = `${command.provider}:${command.modelId}`;
        pi.level = "medium";
      }
      if (command.type === "set_thinking_level") pi.level = command.level;
      return Response.json({ success: true, data: null });
    }
    throw new Error(`unexpected ${url}`);
  }, { sessionId: "sid" });

  // The pick reaches pi before the switch does, which then puts the default in its place.
  let release;
  holdSetModel = new Promise((resolve) => { release = resolve; });
  const switching = state.result().handleModelChange("local", "other");
  await state.step();
  await state.result().handleThinkingLevelChange("low");
  holdSetModel = null;
  release();
  await switching;
  await state.step();
  assert.equal(pi.level, "low");
  assert.equal(state.result().displayThinkingLevel, "low");

  // Back to automatic: pi runs the level the composer shows for it, not the earlier pick.
  await state.result().handleThinkingLevelChange("auto");
  await state.step();
  assert.equal(state.result().displayThinkingLevel, "medium");
  assert.equal(pi.level, "medium");
});
