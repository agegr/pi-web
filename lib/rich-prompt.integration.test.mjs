import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { startRpcSession } = await jiti.import("./rpc-manager.ts");
const { createSideSession } = await jiti.import("./session-fork.ts");
const { buildResponsePrompt } = await jiti.import("./response-policy.ts");
const { RICH_RESPONSE_PROMPT_EXTENSION_NAME, RICH_RESPONSE_PROMPT_SECTION } = await jiti.import("./rich-prompt.ts");
const { SUBAGENT_META_TYPE } = await jiti.import("./subagents.ts");
const { splitSystemPrompt } = await jiti.import("./system-prompt-parts.ts");

const richPrompt = buildResponsePrompt();
const sectionTag = `<${RICH_RESPONSE_PROMPT_SECTION}>`;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition, message, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${message}`);
    await delay(5);
  }
}

async function waitIdle(wrapper) {
  await waitFor(() => !wrapper.isRunning(), "session to become idle");
  // Let prompt_done/agent_settled settle before the next request.
  for (let i = 0; i < 5; i += 1) await delay(2);
}

async function fixture(t, { extensionFile } = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-web-rich-prompt-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  await mkdir(agentDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "AGENTS.md"), "PROJECT_CONTEXT_MARKER\n");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "faux",
    defaultModel: "faux-rich",
    retry: { enabled: false },
    compaction: { enabled: false },
  }));
  if (extensionFile) {
    await mkdir(join(agentDir, "extensions"), { recursive: true });
    await writeFile(join(agentDir, "extensions", extensionFile.name), extensionFile.source);
  }

  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  const faux = fauxProvider({ models: [{ id: "faux-rich" }] });
  const originalCreate = ModelRuntime.create;
  ModelRuntime.create = async (...args) => {
    const runtime = await originalCreate.apply(ModelRuntime, args);
    runtime.registerNativeProvider(faux.provider);
    return runtime;
  };
  t.after(() => { ModelRuntime.create = originalCreate; });

  const opened = [];
  async function open(sessionId, sessionFile, startCwd, options) {
    const { session } = await startRpcSession(sessionId, sessionFile, startCwd, options);
    opened.push(session);
    t.after(() => session.shutdown());
    await session.waitUntilReady();
    return session;
  }
  async function openNew(prefix, options) {
    return open(`__new__${prefix}-${randomUUID()}`, "", cwd, options);
  }

  let captured = "";
  function captureNext(reply = "ok") {
    captured = "";
    faux.setResponses([(context) => {
      captured = getCurrentSystemPrompt(context.messages);
      return fauxAssistantMessage([fauxText(reply)]);
    }]);
  }
  function capturedPrompt() {
    return captured;
  }

  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, agentDir, cwd, faux, open, openNew, captureNext, capturedPrompt };
}

function hasRichExtension(session) {
  return session.inner.resourceLoader.getExtensions().extensions
    .some((extension) => String(extension.path).includes(RICH_RESPONSE_PROMPT_EXTENSION_NAME));
}

test("a normal session appends rich responses only for the flagged direct prompt and shows it in the System panel", async (t) => {
  const f = await fixture(t);
  const session = await f.openNew("normal");
  assert.equal(hasRichExtension(session), true, "the normal web session registers the hidden inline extension");

  f.captureNext("plain reply");
  await session.send({ type: "prompt", message: "plain question" });
  await waitIdle(session);
  const base = f.capturedPrompt();
  assert.ok(base.includes("PROJECT_CONTEXT_MARKER"));
  assert.equal(base.includes(sectionTag), false);
  assert.equal(base.includes(richPrompt), false);

  // Extensions are read from this live session's UI host when the run is prepared.
  const declaredExtension = {
    version: 1,
    type: "ext.runner.duration",
    description: "Duration of a run",
    fields: { seconds: "number" },
    example: { seconds: 42 },
    template: { type: "metric", props: { label: "Seconds", value: { field: "seconds" } } },
  };
  const originalGetExtensions = session.ui.getResponseExtensions;
  session.ui.getResponseExtensions = () => [declaredExtension];
  t.after(() => { session.ui.getResponseExtensions = originalGetExtensions; });
  const richWithExtension = buildResponsePrompt([declaredExtension]);
  f.captureNext("rich reply");
  await session.send({ type: "prompt", message: "compare runs", richResponses: 1 });
  await waitIdle(session);
  const withRich = f.capturedPrompt();
  assert.ok(withRich.includes(`<${RICH_RESPONSE_PROMPT_SECTION}>\n${richWithExtension}\n</${RICH_RESPONSE_PROMPT_SECTION}>`));
  assert.ok(withRich.includes("ext.runner.duration"));
  assert.ok(withRich.startsWith(base), "preceding prompt text is kept");
  const state = await session.send({ type: "get_state" });
  assert.ok(state.systemPrompt.includes(richWithExtension), "the System panel reads the actual prompt");
  assert.ok(state.systemPrompt.includes("PROJECT_CONTEXT_MARKER"));
  const parts = splitSystemPrompt(state.systemPrompt);
  assert.ok(parts.some((part) => part.name === RICH_RESPONSE_PROMPT_SECTION && part.text.includes("ext.runner.duration")));
  session.ui.getResponseExtensions = originalGetExtensions;

  f.captureNext("off again");
  await session.send({ type: "prompt", message: "plain again" });
  await waitIdle(session);
  const afterOff = f.capturedPrompt();
  assert.equal(afterOff.includes(sectionTag), false, "a later request without the flag is clean");
  assert.equal(afterOff.includes(richPrompt), false);
  const stateAfterOff = await session.send({ type: "get_state" });
  assert.equal(stateAfterOff.systemPrompt.includes(sectionTag), false, "the section is removed from the visible prompt");
  assert.equal(stateAfterOff.systemPrompt.includes(richPrompt), false);
});

test("extension commands and queued prompts with the flag do not activate rich responses", async (t) => {
  const f = await fixture(t, {
    extensionFile: {
      name: "rich-command.js",
      source: `export default function (pi) {
  pi.registerCommand("rich-probe", {
    description: "start a run from an extension command",
    handler: async (args) => { pi.sendUserMessage(args || "from command"); },
  });
}
`,
    },
  });
  const session = await f.openNew("command");
  await waitFor(() => session.inner.resourceLoader.getExtensions().extensions.some((extension) => extension.commands?.has("rich-probe")), "command registration");

  // A queued (steer/follow-up) submission never gets a new run's rich prompt even when flagged.
  f.captureNext("queued reply");
  await session.send({ type: "prompt", message: "queued text", richResponses: 1, streamingBehavior: "followUp" });
  await waitIdle(session);
  assert.equal(f.capturedPrompt().includes(sectionTag), false);

  // A registered extension command's own user message is not the flagged direct prompt.
  f.captureNext("command reply");
  await session.send({ type: "prompt", message: "/rich-probe command run", richResponses: 1 });
  await waitFor(() => f.capturedPrompt().includes("PROJECT_CONTEXT_MARKER"), "extension command run");
  await waitIdle(session);
  assert.ok(f.capturedPrompt().includes("PROJECT_CONTEXT_MARKER"));
  assert.equal(f.capturedPrompt().includes(sectionTag), false);
  const state = await session.send({ type: "get_state" });
  assert.equal(state.systemPrompt.includes(sectionTag), false);
});

test("another normal session running at the same time is not affected by a flagged prompt", async (t) => {
  const f = await fixture(t);
  const richSession = await f.openNew("concurrent-rich");
  const plainSession = await f.openNew("concurrent-plain");
  const captured = new Map();
  const capture = (context) => {
    const message = [...context.messages].reverse().find((entry) => entry.role === "user");
    const content = message?.content;
    const text = typeof content === "string"
      ? content
      : (content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("");
    captured.set(text, getCurrentSystemPrompt(context.messages));
    return fauxAssistantMessage([fauxText("ok")]);
  };
  f.faux.setResponses([capture, capture]);
  await Promise.all([
    richSession.send({ type: "prompt", message: "RICH_SESSION_QUESTION", richResponses: 1 }),
    plainSession.send({ type: "prompt", message: "PLAIN_SESSION_QUESTION" }),
  ]);
  await waitFor(() => captured.size === 2, "both concurrent requests to answer");
  await Promise.all([waitIdle(richSession), waitIdle(plainSession)]);
  assert.ok(captured.get("RICH_SESSION_QUESTION").includes(sectionTag));
  assert.ok(captured.get("RICH_SESSION_QUESTION").includes(richPrompt));
  assert.equal(captured.get("PLAIN_SESSION_QUESTION").includes(sectionTag), false);
  assert.equal(captured.get("PLAIN_SESSION_QUESTION").includes(richPrompt), false);
});

test("Chat only, side chats and subagents do not register or apply rich responses", async (t) => {
  const f = await fixture(t);

  // Chat only: exact system prompt from context files only.
  const chatOnly = await f.openNew("chat-only", { toolNames: [] });
  assert.equal(chatOnly.isChatOnly(), true);
  assert.equal(hasRichExtension(chatOnly), false);
  f.captureNext("chat reply");
  await chatOnly.send({ type: "prompt", message: "hello", richResponses: 1 });
  await waitIdle(chatOnly);
  const chatPrompt = f.capturedPrompt();
  assert.equal(chatPrompt.trim(), "PROJECT_CONTEXT_MARKER");
  assert.equal(chatPrompt.includes(sectionTag), false);

  // Side chat forked from a normal session's file.
  const parent = await f.openNew("parent");
  f.captureNext("parent reply");
  await parent.send({ type: "prompt", message: "parent prompt" });
  await waitIdle(parent);
  const parentFile = parent.sessionFile;
  assert.ok(parentFile);
  const side = createSideSession(parentFile);
  const sideSession = await f.open(side.sessionId, side.path, undefined);
  assert.equal(hasRichExtension(sideSession), false);
  f.captureNext("side reply");
  await sideSession.send({ type: "prompt", message: "side question", richResponses: 1 });
  await waitIdle(sideSession);
  assert.equal(f.capturedPrompt().includes(sectionTag), false);

  // Subagent with a persisted resource snapshot.
  const manager = SessionManager.create(f.cwd, join(f.agentDir, "sessions"));
  manager.appendCustomEntry(SUBAGENT_META_TYPE, {
    version: 1,
    parentSessionId: "parent-session",
    parentSessionPath: join(f.agentDir, "sessions", "parent.jsonl"),
    resourceSnapshot: {
      version: 1,
      appendSystemPrompt: ["CHILD_PROMPT_MARKER"],
      tools: ["read"],
      loadSkills: false,
      loadExtensions: false,
      codemode: false,
      mcp: false,
    },
  });
  // pi writes a session file once a user message exists.
  manager.appendMessage({ role: "user", content: "earlier child task", timestamp: Date.now() });
  manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "earlier child reply" }], timestamp: Date.now() });
  const subagentFile = manager.getSessionFile();
  const subagent = await f.open(manager.getSessionId(), subagentFile, undefined);
  assert.equal(hasRichExtension(subagent), false);
  f.captureNext("subagent reply");
  await subagent.send({ type: "prompt", message: "subagent task", richResponses: 1 });
  await waitIdle(subagent);
  assert.equal(f.capturedPrompt().includes(sectionTag), false);
});
