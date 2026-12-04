// The example command card, examples/pi-tic-tac-toe, installed as a pi package and run through
// pi-web: the claim from its command, a move from the card, the agent's reply, closing it.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

const PACKAGE_DIR = resolve(import.meta.dirname, "../examples/pi-tic-tac-toe");
// The package's first-run hint remembers itself in pi's agent dir: never the real one.
process.env.PI_CODING_AGENT_DIR = await mkdtemp(join(tmpdir(), "pi-web-tic-tac-toe-agent-"));
test.after(() => rm(process.env.PI_CODING_AGENT_DIR, { recursive: true, force: true }));
const EMPTY = { board: Array(9).fill(""), turn: "X", winner: null, line: null, last: null, score: { X: 0, O: 0, draw: 0 }, stalled: false };

async function waitFor(condition, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await delay(20);
  }
}

async function startSession(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-tic-tac-toe-"));
  const faux = fauxProvider({ models: [{ id: "faux-tic-tac-toe" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({ packages: [PACKAGE_DIR] });
  const eventBus = createEventBus();
  const webPlugins = new WebPluginHost(eventBus);
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    settingsManager,
    eventBus,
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
    model: faux.getModel("faux-tic-tac-toe"),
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
  const requests = [];
  wrapper.onEvent((event) => {
    if (event.type === "extension_ui_request" && event.method === "custom") requests.push(event);
  });
  return { wrapper, faux, requests };
}

test("the board opens as a panel card from the package's folder, beside an idle session", async (t) => {
  const { wrapper, requests } = await startSession(t);
  await wrapper.send({ type: "prompt", message: "/tic-tac-toe" });
  const request = requests[0];
  assert.deepEqual(request.webCard, { placement: "panel", props: EMPTY });
  assert.equal(wrapper.isRunning(), false);
  assert.equal(wrapper.isAwaitingInput(), false);

  const card = wrapper.ui.getCustomUiCardModule(request.id);
  assert.equal(card.root, PACKAGE_DIR);
  assert.equal(card.entry, join(PACKAGE_DIR, "web", "board.ts"));
  const loaded = readWebCardModule(card);
  assert.equal(loaded.ok, true);
  const cardModule = await import(`data:text/javascript;base64,${Buffer.from(loaded.code).toString("base64")}`);
  assert.equal(typeof cardModule.default, "function");

  await wrapper.send({ type: "custom_ui_result", id: request.id });
  await waitFor(() => requests.some((event) => event.id === request.id && event.closed));
});

test("the card's move hands the turn to the agent, whose move reaches the card", async (t) => {
  const { wrapper, faux, requests } = await startSession(t);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("tic_tac_toe_play", { cell: 1 }, { id: "call-1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("Your move.")]),
  ]);
  await wrapper.send({ type: "prompt", message: "/tic-tac-toe" });
  const request = requests[0];

  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { type: "play", cell: 4 } });
  await waitFor(() => requests.at(-1).webCard?.props?.board?.[0] === "O");
  await waitFor(() => !wrapper.isRunning());
  assert.deepEqual(requests.at(-1).webCard.props, { ...EMPTY, board: ["O", "", "", "", "X", "", "", "", ""], last: 0 });
  assert.equal(wrapper.isAwaitingInput(), false, "the agent's turn is not a question to the person");
  assert.ok(wrapper.ui.activeCustomUis.has(request.id), "the board stays open");

  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { type: "new" } });
  assert.deepEqual(requests.at(-1).webCard.props.board, Array(9).fill(""));
  await wrapper.send({ type: "custom_ui_result", id: request.id });
});

test("a run that ends without the agent's move offers to ask it again", async (t) => {
  const { wrapper, faux, requests } = await startSession(t);
  faux.setResponses([
    fauxAssistantMessage([fauxText("Nice move!")]),
    fauxAssistantMessage([fauxToolCall("tic_tac_toe_play", { cell: 3 }, { id: "call-1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("Your move.")]),
  ]);
  await wrapper.send({ type: "prompt", message: "/tic-tac-toe" });
  const request = requests[0];

  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { type: "play", cell: 4 } });
  await waitFor(() => requests.at(-1).webCard?.props?.stalled === true);
  assert.equal(requests.at(-1).webCard.props.turn, "O");

  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { type: "nudge" } });
  await waitFor(() => requests.at(-1).webCard?.props?.board?.[2] === "O");
  await waitFor(() => !wrapper.isRunning());
  assert.equal(requests.at(-1).webCard.props.stalled, false);
  await wrapper.send({ type: "custom_ui_result", id: request.id });
});

test("a won game draws its line and counts in the score", async (t) => {
  const { wrapper, faux, requests } = await startSession(t);
  // X plays 1, 2, 3 (cells 0, 1, 2); the agent answers 4 and 5.
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("tic_tac_toe_play", { cell: 4 }, { id: "call-1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("ok")]),
    fauxAssistantMessage([fauxToolCall("tic_tac_toe_play", { cell: 5 }, { id: "call-2" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("ok")]),
    fauxAssistantMessage([fauxText("Well played.")]),
  ]);
  await wrapper.send({ type: "prompt", message: "/tic-tac-toe" });
  const request = requests[0];
  for (const [cell, agentCell] of [[0, 3], [1, 4], [2, null]]) {
    await wrapper.send({ type: "custom_ui_message", id: request.id, message: { type: "play", cell } });
    if (agentCell !== null) await waitFor(() => requests.at(-1).webCard?.props?.board?.[agentCell] === "O");
    await waitFor(() => !wrapper.isRunning());
  }
  const props = requests.at(-1).webCard.props;
  assert.equal(props.winner, "X");
  assert.deepEqual(props.line, [0, 1, 2]);
  assert.deepEqual(props.score, { X: 1, O: 0, draw: 0 });
  assert.equal(props.stalled, false, "a finished game waits for nobody");
  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { type: "new" } });
  assert.deepEqual(requests.at(-1).webCard.props, { ...EMPTY, score: { X: 1, O: 0, draw: 0 } });
  await wrapper.send({ type: "custom_ui_result", id: request.id });
});
