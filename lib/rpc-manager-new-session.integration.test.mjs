import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createEventBus,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(join(tmpdir(), "pi-web-new-session-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { WebPluginHost } = await jiti.import("./web-plugins.ts");
const { writeUnflushedSession } = await jiti.import("./session-file-write.ts");

test.after(() => rm(agentDir, { recursive: true, force: true }));

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition, ms = 5000) {
  const end = Date.now() + ms;
  while (!condition() && Date.now() < end) await sleep(10);
}

const header = (file) => JSON.parse(readFileSync(file, "utf8").split("\n")[0]);

/**
 * A persisted session whose extension commands can open a new session, the way the registry
 * starts one: the replacement is an AgentSessionWrapper of its own on the file pi-web wrote.
 */
async function startSession(t, extension) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-new-session-cwd-"));
  const sessionDir = await mkdtemp(join(tmpdir(), "pi-web-new-session-dir-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  t.after(() => rm(sessionDir, { recursive: true, force: true }));
  const faux = fauxProvider({ models: [{ id: "faux-new-session" }] });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const started = [];

  async function open(sessionManager, startOptions) {
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      extensionFactories: [extension],
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      model: faux.getModel("faux-new-session"),
      ...(startOptions?.thinkingLevel ? { thinkingLevel: startOptions.thinkingLevel } : {}),
      sessionManager,
      settingsManager,
      resourceLoader,
    });
    const events = [];
    const wrapper = new AgentSessionWrapper(session, {
      startNewSession: async (newSessionId, newSessionFile, newOptions) => {
        const next = await open(SessionManager.open(newSessionFile, dirname(newSessionFile)), newOptions);
        started.push({ newSessionId, newSessionFile, options: newOptions, wrapper: next.wrapper });
        return next.wrapper;
      },
    });
    t.after(() => wrapper.destroy());
    wrapper.start();
    wrapper.onEvent((event) => events.push(event));
    wrapper.beginExtensionBinding();
    await wrapper.waitUntilReady();
    return { session, wrapper, events };
  }

  const source = await open(SessionManager.create(cwd, sessionDir));
  return { faux, cwd, sessionDir, started, ...source };
}

test("an extension command's ctx.newSession() opens a session of its own and the page follows it (#2155)", async (t) => {
  const seen = { beforeSwitch: [], withSession: [], setupFile: null };
  const { faux, wrapper, session, events, started, sessionDir } = await startSession(t, (pi) => {
    pi.on("session_before_switch", (event) => { seen.beforeSwitch.push(event.reason); });
    pi.registerCommand("nuova", {
      handler: async (_args, ctx) => {
        const parentSession = ctx.sessionManager.getSessionFile();
        const result = await ctx.newSession({
          parentSession,
          setup: async (sessionManager) => {
            seen.setupFile = sessionManager.getSessionFile();
            sessionManager.appendCustomEntry("handoff-test", { from: parentSession });
          },
          withSession: async (replacementCtx) => {
            seen.withSession.push(replacementCtx.sessionManager.getSessionId());
            void replacementCtx.sendUserMessage("kickoff brief");
          },
        });
        seen.result = result;
      },
    });
  });

  // The source has a conversation, so it is on disk as the handoff's parent.
  faux.setResponses([fauxAssistantMessage([fauxText("first")])]);
  await wrapper.send({ type: "prompt", message: "hello" });
  await waitFor(() => events.some((e) => e.type === "agent_settled") && !wrapper.isRunning());
  const sourceFile = session.sessionFile;
  assert.ok(sourceFile && existsSync(sourceFile));

  faux.setResponses([fauxAssistantMessage([fauxText("kickoff answered")])]);
  await wrapper.send({ type: "prompt", message: "/nuova" });
  await waitFor(() => seen.result !== undefined);

  assert.deepEqual(seen.result, { cancelled: false });
  assert.deepEqual(seen.beforeSwitch, ["new"]);
  assert.equal(started.length, 1);
  const [{ newSessionId, newSessionFile, wrapper: next }] = started;
  assert.notEqual(newSessionId, wrapper.sessionId);
  assert.equal(dirname(newSessionFile), dirname(sourceFile));
  assert.equal(dirname(newSessionFile), sessionDir);
  assert.equal(header(newSessionFile).parentSession, sourceFile);
  assert.equal(seen.setupFile, newSessionFile);
  assert.deepEqual(seen.withSession, [newSessionId]);
  assert.equal(next.sessionId, newSessionId);
  // The model the source ran on.
  assert.equal(started[0].options.initialModel?.modelId, "faux-new-session");

  const replaced = events.find((e) => e.type === "session_replaced");
  assert.deepEqual(replaced, { type: "session_replaced", sessionId: wrapper.sessionId, newSessionId });
  // A stream that opens later is told too.
  const late = [];
  if (wrapper.isAlive()) {
    wrapper.onEvent((event) => late.push(event))();
    assert.ok(late.some((e) => e.type === "session_replaced" && e.newSessionId === newSessionId));
  }

  // The kickoff ran in the new session, whose setup entry it kept; the source closed after the command.
  await waitFor(() => !wrapper.isAlive());
  assert.equal(wrapper.isAlive(), false);
  await waitFor(() => next.inner.sessionManager.getEntries().some((e) => e.type === "message" && e.message.role === "assistant"));
  const entries = next.inner.sessionManager.getEntries();
  assert.ok(entries.some((e) => e.type === "custom" && e.customType === "handoff-test"));
  assert.ok(entries.some((e) => e.type === "message" && e.message.role === "user"
    && JSON.stringify(e.message.content).includes("kickoff brief")));
  assert.ok(next.isAlive());
  // The source session's file is kept, untouched by the new one.
  assert.ok(existsSync(sourceFile));
  assert.equal(readdirSync(sessionDir).filter((f) => f.endsWith(".jsonl")).length, 2);
});

test("ctx.newSession() from a follow-up command queued at agent_settled, as pi-agent-handoff sends it", async (t) => {
  const state = { pending: true, result: undefined };
  const { faux, wrapper, events, started } = await startSession(t, (pi) => {
    pi.on("agent_settled", () => {
      if (!state.pending) return;
      state.pending = false;
      pi.sendUserMessage("/handoff-new", { deliverAs: "followUp", expandPromptTemplates: true });
    });
    pi.registerCommand("handoff-new", {
      handler: async (_args, ctx) => {
        state.result = await ctx.newSession({ parentSession: ctx.sessionManager.getSessionFile() });
      },
    });
  });
  // Only the source's first run settles while the handoff is pending.
  faux.setResponses([fauxAssistantMessage([fauxText("reply")])]);
  await wrapper.send({ type: "prompt", message: "work" });
  await waitFor(() => state.result !== undefined);
  assert.deepEqual(state.result, { cancelled: false });
  assert.equal(started.length, 1);
  assert.ok(events.some((e) => e.type === "session_replaced" && e.newSessionId === started[0].newSessionId));
  await waitFor(() => !wrapper.isAlive());
  assert.equal(wrapper.isAlive(), false);
});

test("session_before_switch may cancel ctx.newSession(), which then opens nothing", async (t) => {
  const seen = {};
  const { faux, wrapper, events, started, sessionDir } = await startSession(t, (pi) => {
    pi.on("session_before_switch", () => ({ cancel: true }));
    pi.registerCommand("nuova", {
      handler: async (_args, ctx) => { seen.result = await ctx.newSession(); },
    });
  });
  faux.setResponses([fauxAssistantMessage([fauxText("first")])]);
  await wrapper.send({ type: "prompt", message: "hello" });
  await waitFor(() => events.some((e) => e.type === "agent_settled") && !wrapper.isRunning());
  await wrapper.send({ type: "prompt", message: "/nuova" });
  await waitFor(() => seen.result !== undefined);
  assert.deepEqual(seen.result, { cancelled: true });
  assert.equal(started.length, 0);
  assert.equal(events.some((e) => e.type === "session_replaced"), false);
  await sleep(100);
  assert.ok(wrapper.isAlive());
  assert.equal(readdirSync(sessionDir).filter((f) => f.endsWith(".jsonl")).length, 1);
});

test("without a way to start sessions (a subagent, a side chat) ctx.newSession() stays cancelled", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-new-session-none-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const faux = fauxProvider({ models: [{ id: "faux-none" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory();
  const seen = {};
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: [(pi) => pi.registerCommand("nuova", { handler: async (_a, ctx) => { seen.result = await ctx.newSession(); } })],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd, agentDir, modelRuntime, model: faux.getModel("faux-none"),
    sessionManager: SessionManager.inMemory(cwd), settingsManager, resourceLoader,
  });
  const wrapper = new AgentSessionWrapper(session, {});
  t.after(() => wrapper.destroy());
  wrapper.start();
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  await wrapper.send({ type: "prompt", message: "/nuova" });
  await waitFor(() => seen.result !== undefined);
  assert.deepEqual(seen.result, { cancelled: true });
  await nextTurn();
  assert.ok(wrapper.isAlive());
});

test("ctx.newSession() without options still lands beside the source with parentSession set, on its thinking level", async (t) => {
  const seen = {};
  const { faux, wrapper, session, events, started } = await startSession(t, (pi) => {
    pi.registerCommand("nuova", {
      handler: async (_args, ctx) => { seen.result = await ctx.newSession(); },
    });
  });
  session.setThinkingLevel("high");
  faux.setResponses([fauxAssistantMessage([fauxText("first")])]);
  await wrapper.send({ type: "prompt", message: "hello" });
  await waitFor(() => events.some((e) => e.type === "agent_settled") && !wrapper.isRunning());
  const sourceFile = session.sessionFile;
  await wrapper.send({ type: "prompt", message: "/nuova" });
  await waitFor(() => seen.result !== undefined);
  assert.deepEqual(seen.result, { cancelled: false });
  assert.equal(started.length, 1);
  assert.equal(header(started[0].newSessionFile).parentSession, sourceFile);
  assert.equal(dirname(started[0].newSessionFile), dirname(sourceFile));
  assert.equal(started[0].options.thinkingLevel, session.thinkingLevel);
});

test("ctx.newSession() while the source still streams answers { cancelled: true } and writes nothing", async (t) => {
  const seen = {};
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { faux, wrapper, session, events, started, sessionDir } = await startSession(t, (pi) => {
    pi.registerCommand("nuova", {
      handler: async (_args, ctx) => { seen.result = await ctx.newSession(); },
    });
  });
  faux.setResponses([fauxAssistantMessage([fauxText("first")])]);
  await wrapper.send({ type: "prompt", message: "hello" });
  await waitFor(() => events.some((e) => e.type === "agent_settled") && !wrapper.isRunning());
  const files = readdirSync(sessionDir).filter((f) => f.endsWith(".jsonl")).length;
  faux.setResponses([async () => { await gate; return fauxAssistantMessage([fauxText("late")]); }]);
  void wrapper.send({ type: "prompt", message: "long run" });
  await waitFor(() => session.isStreaming);
  assert.ok(session.isStreaming);
  // pi runs an extension command at once, even while the agent streams.
  await wrapper.send({ type: "prompt", message: "/nuova", streamingBehavior: "steer" });
  await waitFor(() => seen.result !== undefined);
  release();
  assert.deepEqual(seen.result, { cancelled: true });
  assert.equal(started.length, 0);
  assert.equal(events.some((e) => e.type === "session_replaced"), false);
  assert.equal(readdirSync(sessionDir).filter((f) => f.endsWith(".jsonl")).length, files);
  await waitFor(() => !wrapper.isRunning());
  assert.ok(wrapper.isAlive());
});

/** A source session with two finished turns and a `/fork-now` command that forks as `args` (JSON) says. */
async function startForkSource(t, onFork = () => undefined) {
  const seen = { asked: [], forked: [] };
  const source = await startSession(t, (pi) => {
    pi.on("session_before_fork", (event) => {
      seen.asked.push([event.entryId, event.position]);
      return onFork(event);
    });
    pi.registerCommand("fork-now", {
      handler: async (args, ctx) => {
        const { entryId, position } = JSON.parse(args);
        try {
          seen.result = await ctx.fork(entryId, {
            ...(position ? { position } : {}),
            withSession: async (next) => { seen.forked.push(next.sessionManager.getSessionId()); },
          });
        } catch (error) {
          seen.result = error.message;
        }
      },
    });
  });
  const { faux, wrapper, session } = source;
  for (const text of ["one", "two"]) {
    faux.setResponses([fauxAssistantMessage([fauxText(`answer ${text}`)])]);
    await wrapper.send({ type: "prompt", message: `ask ${text}` });
    await waitFor(() => !wrapper.isRunning());
  }
  const messages = session.sessionManager.getBranch().filter((entry) => entry.type === "message" && entry.message.role !== "system");
  const fork = async (command) => {
    await wrapper.send({ type: "prompt", message: `/fork-now ${JSON.stringify(command)}` });
    await waitFor(() => seen.result !== undefined);
    return seen.result;
  };
  return { ...source, seen, messages, fork, sourceFile: session.sessionFile };
}

const roles = (file) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
  .filter((entry) => entry.type === "message" && entry.message.role !== "system").map((entry) => entry.message.role);

test("an extension command's ctx.fork() copies the branch before a message and hands its text to the composer", async (t) => {
  const { wrapper, events, started, seen, messages, fork, sourceFile } = await startForkSource(t);
  const before = readFileSync(sourceFile, "utf8");
  assert.deepEqual(messages.map((entry) => entry.message.role), ["user", "assistant", "user", "assistant"]);

  assert.deepEqual(await fork({ entryId: messages[2].id }), { cancelled: false });
  assert.deepEqual(seen.asked, [[messages[2].id, "before"]]);
  assert.equal(started.length, 1);
  const [{ newSessionId, newSessionFile, options }] = started;
  assert.deepEqual(roles(newSessionFile), ["user", "assistant"]);
  assert.equal(header(newSessionFile).parentSession, sourceFile);
  assert.deepEqual(options, {}, "the copied branch says its own model and tools");
  assert.deepEqual(seen.forked, [newSessionId]);
  assert.deepEqual(events.find((e) => e.type === "session_replaced"), {
    type: "session_replaced", sessionId: wrapper.sessionId, newSessionId, editorText: "ask two",
  });
  assert.equal(readFileSync(sourceFile, "utf8"), before, "the source file is untouched");
  await waitFor(() => !wrapper.isAlive());
  assert.equal(wrapper.isAlive(), false, "the source closes once the command has ended");
});

test("ctx.fork() before the first message starts an empty session, and position at keeps the entry", async (t) => {
  const first = await startForkSource(t);
  assert.deepEqual(await first.fork({ entryId: first.messages[0].id }), { cancelled: false });
  assert.deepEqual(roles(first.started[0].newSessionFile), []);
  assert.equal(header(first.started[0].newSessionFile).parentSession, first.sourceFile);
  assert.equal(first.events.find((e) => e.type === "session_replaced").editorText, "ask one");

  const at = await startForkSource(t);
  assert.deepEqual(await at.fork({ entryId: at.messages[1].id, position: "at" }), { cancelled: false });
  assert.deepEqual(roles(at.started[0].newSessionFile), ["user", "assistant"]);
  assert.equal("editorText" in at.events.find((e) => e.type === "session_replaced"), false);
});

test("ctx.fork() writes nothing when a handler cancels or the entry cannot be forked", async (t) => {
  const cancelled = await startForkSource(t, () => ({ cancel: true }));
  const files = () => readdirSync(cancelled.sessionDir).length;
  const count = files();
  assert.deepEqual(await cancelled.fork({ entryId: cancelled.messages[2].id }), { cancelled: true });
  assert.equal(files(), count);

  const invalid = await startForkSource(t);
  assert.equal(await invalid.fork({ entryId: invalid.messages[1].id }), "Invalid entry ID for forking");
  assert.equal(invalid.started.length, 0);
  assert.equal(invalid.wrapper.isAlive(), true);
});

/** A persisted session inside Pi Web's default sessions dir so `listAllSessions()` lists it. */
function createListedSessionFile(t, cwd, projectSlug) {
  const dir = join(agentDir, "sessions", projectSlug);
  mkdirSync(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manager = SessionManager.create(cwd, dir);
  const sessionFile = manager.getSessionFile();
  assert.ok(writeUnflushedSession(manager, sessionFile));
  return { sessionId: manager.getSessionId(), sessionFile };
}

test("ctx.switchSession() opens a listed session, runs withSession, and leaves the source alive (#2647)", async (t) => {
  const seen = { beforeSwitch: [], withSession: [], results: [] };
  const { cwd, wrapper, events, started } = await startSession(t, (pi) => {
    pi.on("session_before_switch", (event) => {
      seen.beforeSwitch.push({ reason: event.reason, targetSessionFile: event.targetSessionFile });
    });
    pi.registerCommand("go", {
      handler: async (args, ctx) => {
        const result = await ctx.switchSession(args.trim(), {
          withSession: async (nextCtx) => {
            seen.withSession.push(nextCtx.sessionManager.getSessionId());
          },
        });
        seen.results.push(result);
      },
    });
  });

  const targetA = createListedSessionFile(t, cwd, `switch-a-${Date.now()}`);
  const targetB = createListedSessionFile(t, cwd, `switch-b-${Date.now()}`);

  await wrapper.send({ type: "prompt", message: `/go ${targetA.sessionFile}` });
  await waitFor(() => seen.results.length === 1);
  assert.deepEqual(seen.results[0], { cancelled: false });
  assert.deepEqual(seen.beforeSwitch, [{ reason: "resume", targetSessionFile: targetA.sessionFile }]);
  assert.deepEqual(seen.withSession, [targetA.sessionId]);
  assert.equal(started.length, 1);
  assert.equal(started[0].newSessionId, targetA.sessionId);
  assert.equal(started[0].newSessionFile, targetA.sessionFile);
  const [{ session: row, ...replaced }, ...more] = events.filter((e) => e.type === "session_replaced");
  assert.deepEqual(replaced, { type: "session_replaced", sessionId: wrapper.sessionId, newSessionId: targetA.sessionId, keepSource: true });
  assert.deepEqual(more, []);
  // The row the page opens it with: its list may not have the file yet.
  assert.deepEqual({ id: row.id, path: row.path, cwd: row.cwd }, { id: targetA.sessionId, path: targetA.sessionFile, cwd });

  // Unlike newSession/fork, the source stays alive and does not replay session_replaced to later streams.
  await sleep(100);
  assert.equal(wrapper.isAlive(), true);
  const late = [];
  wrapper.onEvent((event) => late.push(event))();
  assert.equal(late.some((e) => e.type === "session_replaced"), false);

  // Returning to the source later allows switching again.
  await wrapper.send({ type: "prompt", message: `/go ${targetB.sessionFile}` });
  await waitFor(() => seen.results.length === 2);
  assert.deepEqual(seen.results[1], { cancelled: false });
  assert.deepEqual(seen.withSession, [targetA.sessionId, targetB.sessionId]);
  assert.equal(wrapper.isAlive(), true);
});

test("ctx.switchSession() from a panel web card's onMessage switches and keeps the panel open (#2647)", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-switch-card-cwd-"));
  const extDir = await mkdtemp(join(tmpdir(), "pi-web-switch-card-ext-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  t.after(() => rm(extDir, { recursive: true, force: true }));
  await writeFile(join(extDir, "card.js"), "export default function () { return {}; }\n");
  await writeFile(join(extDir, "index.js"), `export default function (pi) {
    pi.registerCommand("sessions-panel", {
      handler: async (_args, ctx) => {
        await ctx.ui.custom((_tui, _theme, _kb, _done) => {
          pi.events.emit("pi-web/v1/claim-ui", {
            entry: "./card.js",
            placement: "panel",
            props: () => ({ ok: true }),
            onMessage: async (msg) => {
              if (msg && msg.path) await ctx.switchSession(msg.path);
            },
          });
          return { render: () => ["Sessions"], invalidate() {} };
        });
      },
    });
  }\n`);

  const faux = fauxProvider({ models: [{ id: "faux-switch-card" }] });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory();
  const eventBus = createEventBus();
  const webPlugins = new WebPluginHost(eventBus);
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    eventBus,
    additionalExtensionPaths: [extDir],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model: faux.getModel("faux-switch-card"),
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
    resourceLoader,
  });
  const started = [];
  const wrapper = new AgentSessionWrapper(session, {
    webPlugins,
    startNewSession: async (newSessionId, newSessionFile) => {
      const next = await createAgentSession({
        cwd,
        agentDir,
        modelRuntime,
        model: faux.getModel("faux-switch-card"),
        sessionManager: SessionManager.open(newSessionFile, dirname(newSessionFile)),
        settingsManager,
        resourceLoader,
      });
      const nextWrapper = new AgentSessionWrapper(next.session, {});
      t.after(() => nextWrapper.destroy());
      nextWrapper.start();
      nextWrapper.beginExtensionBinding();
      await nextWrapper.waitUntilReady();
      started.push({ newSessionId, newSessionFile });
      return nextWrapper;
    },
  });
  t.after(() => wrapper.destroy());
  wrapper.start();
  const events = [];
  wrapper.onEvent((event) => events.push(event));
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();

  await wrapper.send({ type: "prompt", message: "/sessions-panel" });
  await waitFor(() => events.some((e) => e.type === "extension_ui_request" && e.method === "custom" && e.webCard?.placement === "panel"));
  const request = events.find((e) => e.type === "extension_ui_request" && e.method === "custom" && e.webCard?.placement === "panel");
  assert.ok(request);

  const target = createListedSessionFile(t, cwd, `switch-panel-${Date.now()}`);
  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { path: target.sessionFile } });
  await waitFor(() => events.some((e) => e.type === "session_replaced"));
  assert.equal(started.length, 1);
  assert.equal(started[0].newSessionId, target.sessionId);
  assert.equal(wrapper.isAlive(), true);
  assert.equal(events.some((e) => e.type === "extension_ui_closed" && e.id === request.id), false, "the panel card stays open");

  // An unlisted path from async onMessage is refused and reported as extension_error (never unhandled).
  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { path: join(cwd, "unlisted.jsonl") } });
  await waitFor(() => events.some((e) => e.type === "extension_error" && e.event === "web_card_message"));
  assert.equal(started.length, 1);
  assert.equal(wrapper.isAlive(), true);
});

test("ctx.switchSession() honours session_before_switch cancel and refuses unlisted files (#2647)", async (t) => {
  const seen = { cancelled: undefined, error: undefined };
  const cancelSource = await startSession(t, (pi) => {
    pi.on("session_before_switch", () => ({ cancel: true }));
    pi.registerCommand("go", {
      handler: async (args, ctx) => { seen.cancelled = await ctx.switchSession(args.trim()); },
    });
  });
  const listed = createListedSessionFile(t, cancelSource.cwd, `switch-cancel-${Date.now()}`);
  await cancelSource.wrapper.send({ type: "prompt", message: `/go ${listed.sessionFile}` });
  await waitFor(() => seen.cancelled !== undefined);
  assert.deepEqual(seen.cancelled, { cancelled: true });
  assert.equal(cancelSource.started.length, 0);
  assert.equal(cancelSource.events.some((e) => e.type === "session_replaced"), false);

  const refuseSource = await startSession(t, (pi) => {
    pi.registerCommand("go", {
      handler: async (args, ctx) => {
        try {
          seen.error = await ctx.switchSession(args.trim());
        } catch (error) {
          seen.error = error instanceof Error ? error.message : String(error);
        }
      },
    });
  });
  const outsideFile = join(refuseSource.cwd, "outside.jsonl");
  await writeFile(outsideFile, `${JSON.stringify({ type: "session", version: 3, id: "outside", timestamp: new Date().toISOString(), cwd: refuseSource.cwd })}\n`);
  await refuseSource.wrapper.send({ type: "prompt", message: `/go ${outsideFile}` });
  await waitFor(() => seen.error !== undefined);
  assert.equal(seen.error, "Session file is not listed");
  assert.equal(refuseSource.started.length, 0);
  assert.equal(refuseSource.events.some((e) => e.type === "session_replaced"), false);
  assert.equal(refuseSource.wrapper.isAlive(), true);
});

test("side chats and subagents keep answering { cancelled: true } for ctx.switchSession() (#2647)", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-switch-none-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const target = createListedSessionFile(t, cwd, `switch-none-${Date.now()}`);
  const faux = fauxProvider({ models: [{ id: "faux-switch-none" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);

  for (const wrapperOptions of [{}, { sideChat: true, startNewSession: async () => { throw new Error("must not start"); } }]) {
    const seen = {};
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd, agentDir, settingsManager, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [(pi) => pi.registerCommand("go", { handler: async (a, ctx) => { seen.result = await ctx.switchSession(a.trim()); } })],
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd, agentDir, modelRuntime, model: faux.getModel("faux-switch-none"),
      sessionManager: SessionManager.inMemory(cwd), settingsManager, resourceLoader,
    });
    const wrapper = new AgentSessionWrapper(session, wrapperOptions);
    t.after(() => wrapper.destroy());
    wrapper.start();
    wrapper.beginExtensionBinding();
    await wrapper.waitUntilReady();
    await wrapper.send({ type: "prompt", message: `/go ${target.sessionFile}` });
    await waitFor(() => seen.result !== undefined);
    assert.deepEqual(seen.result, { cancelled: true });
    assert.equal(wrapper.isAlive(), true);
  }
});
