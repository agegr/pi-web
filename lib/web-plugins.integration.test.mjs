import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createEventBus,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { WebPluginHost, readWebCardModule } = await jiti.import("./web-plugins.ts");

// A pi extension written as ADR 0008 describes: the CLI's TUI component, plus the two
// messages. `claim` false leaves the claim out, as an extension written before cards would.
function extensionSource({ claim = true, cardTool = "ask_user", entry = "./web/card.ts", nested = false } = {}) {
  return `export default function (pi) {
  pi.registerTool({
    name: "ask_user",
    label: "ask_user",
    description: "Ask the user a question",
    parameters: { type: "object", properties: { question: { type: "string" } } },
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      // pi's documented guard for custom(): pi-web renders it, so it says "tui".
      if (ctx.mode !== "tui") return { content: [{ type: "text", text: "no TUI" }] };
      const answer = await ctx.ui.custom((tui, theme, keybindings, done) => {
        ${claim ? `pi.events.emit("pi-web/v1/claim-ui", { toolCallId });` : ""}
        return {
          render: () => ["TUI: " + params.question],
          handleInput: (data) => { if (data === "\\r") done({ answer: "from the TUI" }); },
          invalidate() {},
        };
      });
      return { content: [{ type: "text", text: "answer: " + JSON.stringify(answer ?? null) }], details: { answer } };
    },
  });
  ${nested ? `pi.registerTool({
    name: "script",
    label: "script",
    description: "Call another tool the way a codemode script does",
    parameters: { type: "object", properties: { question: { type: "string" } } },
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const outcome = await ctx.executeTool("ask_user", { question: params.question });
      return { content: outcome.result.content, details: { nested: true } };
    },
  });` : ""}
  pi.events.emit("pi-web/v1/tool-card", { tool: ${JSON.stringify(cardTool)}, entry: ${JSON.stringify(entry)} });
}
`;
}

const CARD_SOURCE = `type Card = { el: HTMLElement; done(value: unknown): boolean };
export default function card(card: Card) {
  card.el.textContent = "web card";
  return { update(next: Card) {} };
}
`;

async function waitFor(condition, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await delay(20);
  }
}

async function startSession(t, options) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-web-plugins-"));
  const extensionDir = join(dir, "ask-user");
  await mkdir(join(extensionDir, "web"), { recursive: true });
  await writeFile(join(extensionDir, "index.js"), extensionSource(options));
  await writeFile(join(extensionDir, "web", "card.ts"), CARD_SOURCE);
  await writeFile(join(dir, "secret.js"), "export default 1;\n");

  const faux = fauxProvider({ models: [{ id: "faux-web-plugins" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({});
  const eventBus = createEventBus();
  const webPlugins = new WebPluginHost(eventBus);
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    settingsManager,
    eventBus,
    additionalExtensionPaths: [extensionDir],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: dir,
    agentDir: dir,
    modelRuntime,
    model: faux.getModel("faux-web-plugins"),
    sessionManager: SessionManager.inMemory(dir),
    settingsManager,
    resourceLoader,
  });
  const wrapper = new AgentSessionWrapper(session, { webPlugins });
  wrapper.start();
  t.after(async () => {
    wrapper.destroy();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  });
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  const customRequests = [];
  wrapper.onEvent((event) => {
    if (event.type === "extension_ui_request" && event.method === "custom" && !event.closed) customRequests.push(event);
  });
  return { dir, extensionDir, wrapper, faux, customRequests };
}

function askOnce(faux) {
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("ask_user", { question: "Pick one" }, { id: "call-1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("thanks")]),
  ]);
}

function toolResultText(wrapper) {
  const result = wrapper.inner.messages.find((message) => message.role === "toolResult");
  return result?.content.map((block) => block.text).join("");
}

test("a card registered from the extension is read from its tool's own folder", async (t) => {
  const { extensionDir, wrapper } = await startSession(t);
  const cards = wrapper.ui.getWebCards();
  assert.deepEqual([...cards.keys()], ["ask_user"]);
  const card = cards.get("ask_user");
  assert.equal(card.root, extensionDir);
  assert.equal(card.entry, join(extensionDir, "web", "card.ts"));
  const loaded = readWebCardModule(card);
  assert.equal(loaded.ok, true);
  assert.match(loaded.code, /export default function card\(card\s*\)/);
  assert.doesNotMatch(loaded.code, /HTMLElement/, "types are stripped");
});

test("an entry outside the tool's folder gives no card", async (t) => {
  const { wrapper } = await startSession(t, { entry: "../secret.js" });
  assert.equal(wrapper.ui.getWebCards().size, 0);
});

test("a registration for a tool pi did not register gives no card", async (t) => {
  const { wrapper } = await startSession(t, { cardTool: "someone_elses_tool" });
  assert.equal(wrapper.ui.getWebCards().size, 0);
});

test("a claimed request is answered by the card through the factory's done", async (t) => {
  const { wrapper, faux, customRequests } = await startSession(t);
  askOnce(faux);
  await wrapper.send({ type: "prompt", message: "ask me" });
  await waitFor(() => customRequests.length > 0);
  const request = customRequests[0];
  assert.deepEqual(request.webCard, { toolCallId: "call-1" });
  assert.deepEqual(request.lines, ["TUI: Pick one"], "the TUI still renders, as the fallback");
  assert.equal(wrapper.isAwaitingInput(), true, "a claimed request still waits on the person");

  await wrapper.send({ type: "custom_ui_result", id: request.id, value: { answer: "B" } });
  await waitFor(() => !wrapper.isRunning());
  assert.equal(toolResultText(wrapper), 'answer: {"answer":"B"}');
});

test("a card claimed by a nested tool call (codemode) is served and answered", async (t) => {
  const { wrapper, faux, customRequests } = await startSession(t, { nested: true });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("script", { question: "Nested question" }, { id: "call-parent" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("thanks")]),
  ]);
  await wrapper.send({ type: "prompt", message: "run a script" });
  await waitFor(() => customRequests.length > 0);
  const request = customRequests[0];
  const nestedId = "call-parent/1";
  assert.deepEqual(request.webCard, {
    toolCallId: nestedId,
    nestedTool: { name: "ask_user", args: { question: "Nested question" } },
  });
  const card = wrapper.ui.getCustomUiCardModule(request.id);
  assert.ok(card, "the nested call's card module is served for its open request");
  assert.equal(card.entry, wrapper.ui.getWebCards().get("ask_user").entry);

  await wrapper.send({ type: "custom_ui_result", id: request.id, value: { answer: "nested B" } });
  await waitFor(() => !wrapper.isRunning());
  assert.equal(toolResultText(wrapper), 'answer: {"answer":"nested B"}');
});

test("a claimed request can still be answered in its TUI panel", async (t) => {
  const { wrapper, faux, customRequests } = await startSession(t);
  askOnce(faux);
  await wrapper.send({ type: "prompt", message: "ask me" });
  await waitFor(() => customRequests.length > 0);
  await wrapper.send({ type: "extension_ui_input", id: customRequests[0].id, data: "\r" });
  await waitFor(() => !wrapper.isRunning());
  assert.equal(toolResultText(wrapper), 'answer: {"answer":"from the TUI"}');
});

test("an unclaimed request takes no card answer", async (t) => {
  const { wrapper, faux, customRequests } = await startSession(t, { claim: false });
  askOnce(faux);
  await wrapper.send({ type: "prompt", message: "ask me" });
  await waitFor(() => customRequests.length > 0);
  const request = customRequests[0];
  assert.equal(request.webCard, undefined);

  await wrapper.send({ type: "custom_ui_result", id: request.id, value: { answer: "forged" } });
  await delay(100);
  assert.equal(wrapper.isAwaitingInput(), true, "the request is still open");
  await wrapper.send({ type: "extension_ui_input", id: request.id, data: "\r" });
  await waitFor(() => !wrapper.isRunning());
  assert.equal(toolResultText(wrapper), 'answer: {"answer":"from the TUI"}');
});

test("Stop settles a claimed request as cancelled", async (t) => {
  const { wrapper, faux, customRequests } = await startSession(t);
  askOnce(faux);
  await wrapper.send({ type: "prompt", message: "ask me" });
  await waitFor(() => customRequests.length > 0);
  await wrapper.send({ type: "abort" });
  await waitFor(() => !wrapper.isRunning());
  assert.equal(wrapper.isAwaitingInput(), false);
});
