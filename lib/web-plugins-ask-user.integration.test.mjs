// The example web plugin, examples/pi-ask-user, installed as a pi package and run through
// pi-web: its card registration, a card's answer, the TUI questionnaire, and a forged answer.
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
const { normalizeAnswers, formatAnswers } = await jiti.import("../examples/pi-ask-user/answers.ts");

const PACKAGE_DIR = resolve(import.meta.dirname, "../examples/pi-ask-user");
// The package's first-run hint remembers itself in pi's agent dir: never the real one.
process.env.PI_CODING_AGENT_DIR = await mkdtemp(join(tmpdir(), "pi-web-ask-user-agent-"));
test.after(() => rm(process.env.PI_CODING_AGENT_DIR, { recursive: true, force: true }));
const HINT = "ask_user is installed: run /ask-user-demo to have the agent ask you a few questions.";

const ONE_QUESTION = [{
  question: "Which database?",
  header: "Database",
  options: [
    { label: "SQLite", description: "One file, no server" },
    { label: "Postgres", description: "A server", preview: "docker run postgres" },
  ],
}];

const TWO_QUESTIONS = [
  ONE_QUESTION[0],
  {
    question: "Which extras?",
    header: "Extras",
    multiSelect: true,
    options: [
      { label: "Search", description: "Full-text search" },
      { label: "Export", description: "CSV export" },
      { label: "Audit", description: "An audit log" },
    ],
  },
];

async function waitFor(condition, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await delay(20);
  }
}

async function startSession(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-ask-user-"));
  const faux = fauxProvider({ models: [{ id: "faux-ask-user" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  // Installed as pi installs a local package: from settings, loaded where it is.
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
    model: faux.getModel("faux-ask-user"),
    sessionManager: SessionManager.inMemory(dir),
    settingsManager,
    resourceLoader,
  });
  // startupIssues: kept for later streams, as a session pi-web starts keeps them.
  const wrapper = new AgentSessionWrapper(session, { webPlugins, startupIssues: [] });
  wrapper.start();
  t.after(async () => {
    wrapper.destroy();
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  });
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  const requests = [];
  const notices = [];
  wrapper.onEvent((event) => {
    if (event.type === "extension_ui_request" && event.method === "custom" && !event.closed) requests.push(event);
    if (event.type === "extension_ui_request" && event.method === "notify") notices.push(event.message);
  });
  return { wrapper, faux, requests, notices };
}

async function ask(t, questions) {
  const session = await startSession(t);
  session.faux.setResponses([
    fauxAssistantMessage([fauxToolCall("ask_user", { questions }, { id: "call-1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("thanks")]),
  ]);
  await session.wrapper.send({ type: "prompt", message: "ask me" });
  await waitFor(() => session.requests.length > 0);
  return { ...session, request: session.requests[0] };
}

function toolResult(wrapper) {
  return wrapper.inner.messages.find((message) => message.role === "toolResult");
}

function toolResultText(wrapper) {
  return toolResult(wrapper)?.content.map((block) => block.text).join("");
}

async function typeKeys(wrapper, request, keys) {
  for (const data of keys) await wrapper.send({ type: "extension_ui_input", id: request.id, data });
}

test("the package's card is registered from its own folder and is a valid module", async (t) => {
  const { wrapper } = await startSession(t);
  const card = wrapper.ui.getWebCards().get("ask_user");
  assert.ok(card, "ask_user has a card");
  assert.equal(card.root, PACKAGE_DIR);
  assert.equal(card.entry, join(PACKAGE_DIR, "web", "ask-user.ts"));
  const loaded = readWebCardModule(card);
  assert.equal(loaded.ok, true);
  // Types stripped to plain JavaScript that a browser can import; nothing runs before the call.
  const cardModule = await import(`data:text/javascript;base64,${Buffer.from(loaded.code).toString("base64")}`);
  assert.equal(typeof cardModule.default, "function");
});

test("the card answers through the questionnaire's done", async (t) => {
  const { wrapper, request } = await ask(t, TWO_QUESTIONS);
  assert.deepEqual(request.webCard, { toolCallId: "call-1" });
  await wrapper.send({
    type: "custom_ui_result",
    id: request.id,
    value: [{ selected: ["Postgres"] }, { selected: ["Export", "Search"], other: "  and dark mode  " }],
  });
  await waitFor(() => !wrapper.isRunning());
  assert.equal(
    toolResultText(wrapper),
    'The user answered:\n- Which database? → Postgres\n- Which extras? → Search; Export; (own words) "and dark mode"',
  );
  assert.deepEqual(toolResult(wrapper).details.answers, [
    { selected: ["Postgres"] },
    { selected: ["Search", "Export"], other: "and dark mode" },
  ]);
});

test("a card answer that is not one of the options counts as declined", async (t) => {
  const { wrapper, request } = await ask(t, ONE_QUESTION);
  await wrapper.send({ type: "custom_ui_result", id: request.id, value: [{ selected: ["MongoDB"] }] });
  await waitFor(() => !wrapper.isRunning());
  assert.equal(toolResultText(wrapper), "The user declined to answer the questions.");
  assert.equal(toolResult(wrapper).details.answers, null);
});

test("the TUI questionnaire answers one question with a number key", async (t) => {
  const { wrapper, request } = await ask(t, ONE_QUESTION);
  assert.ok(request.lines.some((line) => line.includes("Which database?")), "the panel's fallback shows the question");
  await typeKeys(wrapper, request, ["2"]);
  await waitFor(() => !wrapper.isRunning());
  assert.equal(toolResultText(wrapper), "The user answered:\n- Which database? → Postgres");
});

test("the TUI questionnaire walks several questions, toggles, writes Other and submits", async (t) => {
  const { wrapper, request } = await ask(t, TWO_QUESTIONS);
  // Q1: pick SQLite, which moves on. Q2: toggle Search and Audit, write Other, leave, submit.
  await typeKeys(wrapper, request, ["1", "1", "3", "4", "x", "y", "\r", "\r", "\r"]);
  await waitFor(() => !wrapper.isRunning());
  assert.equal(
    toolResultText(wrapper),
    'The user answered:\n- Which database? → SQLite\n- Which extras? → Search; Audit; (own words) "xy"',
  );
});

test("the TUI questionnaire takes several lines of the person's own words", async (t) => {
  const { wrapper, request } = await ask(t, ONE_QUESTION);
  // Other is row 3. Ctrl+J is pi's other new-line key, beside Shift+Enter.
  await typeKeys(wrapper, request, ["3", "a", "\n", "b", "\r"]);
  await waitFor(() => !wrapper.isRunning());
  assert.equal(toolResultText(wrapper), 'The user answered:\n- Which database? → (own words) "a\\nb"');
});

test("the tool is the model's alone: declared to it, never called from a codemode script", async (t) => {
  const { wrapper } = await startSession(t);
  const tool = wrapper.inner.getAllTools().find((info) => info.name === "ask_user");
  assert.equal(tool?.exposure, "model-only");
  assert.ok(wrapper.inner.getActiveToolNames().includes("ask_user"));
});

test("Esc in the TUI questionnaire declines", async (t) => {
  const { wrapper, request } = await ask(t, ONE_QUESTION);
  await typeKeys(wrapper, request, ["\x1b"]);
  await waitFor(() => !wrapper.isRunning());
  assert.equal(toolResultText(wrapper), "The user declined to answer the questions.");
});

test("answers are checked against their questions", () => {
  assert.deepEqual(normalizeAnswers(ONE_QUESTION, [{ selected: ["SQLite"] }]), [{ selected: ["SQLite"] }]);
  assert.deepEqual(normalizeAnswers(ONE_QUESTION, [{ selected: [], other: " mine " }]), [{ selected: [], other: "mine" }]);
  assert.equal(normalizeAnswers(ONE_QUESTION, [{ selected: ["SQLite", "Postgres"] }]), undefined, "one pick only");
  assert.equal(normalizeAnswers(ONE_QUESTION, [{ selected: ["SQLite"], other: "also" }]), undefined, "one pick only");
  assert.equal(normalizeAnswers(ONE_QUESTION, [{ selected: [] }]), undefined, "each question answered");
  assert.equal(normalizeAnswers(ONE_QUESTION, [{ selected: "SQLite" }]), undefined);
  assert.equal(normalizeAnswers(ONE_QUESTION, []), undefined);
  assert.equal(normalizeAnswers(ONE_QUESTION, null), undefined);
  assert.equal(
    formatAnswers(ONE_QUESTION, [{ selected: [], other: 'say "hi"' }]),
    'The user answered:\n- Which database? → (own words) "say \\"hi\\""',
  );
});

test("the first session after install says what to try, once", async (t) => {
  await rm(join(process.env.PI_CODING_AGENT_DIR, "pi-ask-user.json"), { force: true });
  const first = await startSession(t);
  // Said as the session started, before this stream subscribed.
  assert.deepEqual(first.notices, [HINT]);
  const second = await startSession(t);
  assert.deepEqual(second.notices, []);
});

test("/ask-user-demo asks the model to use ask_user, and only then", async (t) => {
  const { wrapper, faux } = await startSession(t);
  assert.equal(wrapper.inner.messages.length, 0, "nothing runs on its own");
  faux.setResponses([fauxAssistantMessage([fauxText("Sure.")])]);
  await wrapper.send({ type: "prompt", message: "/ask-user-demo" });
  await waitFor(() => wrapper.inner.messages.some((message) => message.role === "assistant"));
  const user = wrapper.inner.messages.find((message) => message.role === "user");
  const text = typeof user.content === "string" ? user.content : user.content.map((block) => block.text).join("");
  assert.match(text, /ask_user/);
});
