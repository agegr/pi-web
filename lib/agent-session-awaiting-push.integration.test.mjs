import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(join(tmpdir(), "pi-web-awaiting-push-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");

test.after(() => rm(agentDir, { recursive: true, force: true }));

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(condition) {
  for (let i = 0; i < 400 && !condition(); i += 1) await nextTurn();
}
/** Past a 0 ms push delay: a timer, unlike setImmediate, waits for the timers phase. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function startSession(t, extension, { delayMs = 0, suppress = false } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-awaiting-push-cwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const faux = fauxProvider({ models: [{ id: "faux-awaiting" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, extensionFactories: [extension],
    noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd, agentDir, modelRuntime, model: faux.getModel("faux-awaiting"),
    sessionManager: SessionManager.inMemory(cwd), settingsManager, resourceLoader,
  });
  const pushes = [];
  const wrapper = new AgentSessionWrapper(session, {
    onAwaitingInput: (sessionId, _name, requestId, message) => pushes.push({ sessionId, requestId, message }),
    awaitingInputPushDelayMs: delayMs,
    suppressCompletionNotifications: suppress,
  });
  t.after(() => wrapper.destroy());
  wrapper.start();
  const events = [];
  wrapper.onEvent((event) => events.push(event));
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("ask", {}, { id: "call-ask" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("done")]),
  ]);
  const uiRequest = (method) => events.find((event) => event.type === "extension_ui_request" && event.method === method);
  return { session, wrapper, pushes, events, uiRequest };
}

/** A tool that asks the person with `ask(ctx.ui)` while the agent runs. */
const toolAsking = (ask) => (pi) => {
  pi.registerTool({
    name: "ask",
    label: "Ask",
    description: "Asks the person",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      const answer = await ask(ctx.ui);
      return { content: [{ type: "text", text: String(answer) }], details: {} };
    },
  });
};

/** A custom UI that re-renders right after it mounts, and closes on any key. */
const customUi = (options) => toolAsking((ui) => ui.custom((tui, _theme, _keys, done) => {
  setImmediate(() => tui.requestRender());
  return { render: () => ["Pick one"], handleInput: () => done("picked") };
}, options));

test("a run parked on a confirm is pushed once, with the first line of its title", async (t) => {
  const { session, wrapper, pushes, uiRequest } = await startSession(t, toolAsking((ui) => ui.confirm("Delete build/?\nrm -rf build", "sure?")));
  const sending = wrapper.send({ type: "prompt", message: "clean up" });
  await waitFor(() => uiRequest("confirm"));
  await settle();
  const request = uiRequest("confirm");
  assert.deepEqual(pushes, [{ sessionId: session.sessionId, requestId: request.id, message: "Delete build/?" }]);
  await wrapper.send({ type: "extension_ui_response", id: request.id, confirmed: true });
  await sending;
  await waitFor(() => !wrapper.isRunning());
  assert.equal(pushes.length, 1);
});

test("a dialog answered within the delay is not pushed", async (t) => {
  const { wrapper, pushes, uiRequest } = await startSession(t, toolAsking((ui) => ui.select("Which?", ["a", "b"])), { delayMs: 200 });
  const sending = wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => uiRequest("select"));
  await wrapper.send({ type: "extension_ui_response", id: uiRequest("select").id, value: "a" });
  await sending;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(pushes, []);
});

test("a dialog with a timeout answers itself and is not pushed", async (t) => {
  const { wrapper, pushes, uiRequest } = await startSession(t, toolAsking((ui) => ui.confirm("Proceed?", "", { timeout: 60_000 })));
  const sending = wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => uiRequest("confirm"));
  await settle();
  assert.deepEqual(pushes, []);
  await wrapper.send({ type: "extension_ui_response", id: uiRequest("confirm").id, confirmed: true });
  await sending;
});

test("a command's own dialog, with no agent run, is not pushed", async (t) => {
  const { wrapper, pushes, uiRequest } = await startSession(t, (pi) => {
    pi.registerCommand("pick", { handler: async (_args, ctx) => { await ctx.ui.select("Which?", ["a", "b"]); } });
  });
  const sending = wrapper.send({ type: "prompt", message: "/pick" });
  await waitFor(() => uiRequest("select"));
  await settle();
  assert.deepEqual(pushes, []);
  await wrapper.send({ type: "extension_ui_response", id: uiRequest("select").id, value: "a" });
  await sending;
});

test("a command typed during a run keeps its own dialog out of the run's pushes", async (t) => {
  let releaseTool;
  const gate = new Promise((resolve) => { releaseTool = resolve; });
  const { session, wrapper, pushes, uiRequest } = await startSession(t, (pi) => {
    pi.registerTool({
      name: "ask", label: "Ask", description: "Waits", parameters: Type.Object({}),
      async execute() { await gate; return { content: [{ type: "text", text: "ok" }], details: {} }; },
    });
    pi.registerCommand("pick", { handler: async (_args, ctx) => { await ctx.ui.select("Which?", ["a", "b"]); } });
  });
  const running = wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => session.isStreaming);
  const command = wrapper.send({ type: "prompt", message: "/pick" });
  await waitFor(() => uiRequest("select"));
  assert.equal(session.isStreaming, true);
  await settle();
  assert.deepEqual(pushes, []);
  await wrapper.send({ type: "extension_ui_response", id: uiRequest("select").id, value: "a" });
  releaseTool();
  await command;
  await running;
});

test("a run a command starts from idle is pushed like any run", async (t) => {
  const { wrapper, pushes, uiRequest } = await startSession(t, (pi) => {
    toolAsking((ui) => ui.confirm("Delete the branch?", ""))(pi);
    pi.registerCommand("go", { handler: async () => { pi.sendUserMessage("go"); } });
  });
  const sending = wrapper.send({ type: "prompt", message: "/go" });
  await waitFor(() => uiRequest("confirm"));
  await settle();
  assert.deepEqual(pushes.map((push) => push.message), ["Delete the branch?"]);
  await wrapper.send({ type: "extension_ui_response", id: uiRequest("confirm").id, confirmed: true });
  await sending;
});

test("a side chat's or subagent's dialog is not pushed", async (t) => {
  const { wrapper, pushes, uiRequest } = await startSession(t, toolAsking((ui) => ui.confirm("Delete?", "")), { suppress: true });
  const sending = wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => uiRequest("confirm"));
  await settle();
  assert.deepEqual(pushes, []);
  await wrapper.send({ type: "extension_ui_response", id: uiRequest("confirm").id, confirmed: false });
  await sending;
});

test("a custom UI is pushed only when the extension marks it blocked, as pi reports it", async (t) => {
  const plain = await startSession(t, customUi());
  const sendingPlain = plain.wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => plain.uiRequest("custom"));
  await settle();
  assert.equal(plain.wrapper.isAwaitingInput(), true, "the sidebar still shows it waiting");
  assert.deepEqual(plain.pushes, [], "pi reports no blocked status without `blocked`");
  plain.wrapper.send({ type: "extension_ui_input", id: plain.uiRequest("custom").id, data: "x" });
  await sendingPlain;

  const blocked = await startSession(t, customUi({ blocked: { kind: "question", message: "Pick a plan\nmore" } }));
  const sending = blocked.wrapper.send({ type: "prompt", message: "go" });
  await waitFor(() => blocked.events.filter((event) => event.type === "extension_ui_request" && event.method === "custom").length >= 2);
  await settle();
  const id = blocked.uiRequest("custom").id;
  assert.deepEqual(blocked.pushes.map((push) => [push.requestId, push.message]), [[id, "Pick a plan"]], "once, re-renders included");
  blocked.wrapper.send({ type: "extension_ui_input", id, data: "x" });
  await sending;
});
