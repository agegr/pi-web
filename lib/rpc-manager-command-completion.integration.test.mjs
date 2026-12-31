import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(join(tmpdir(), "pi-web-command-completion-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper, runtimeNotificationTitle } = await jiti.import("./rpc-manager.ts");

test.after(() => rm(agentDir, { recursive: true, force: true }));

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

// By the clock, not a number of turns: pi's retry waits on a timer, and an idle machine
// runs hundreds of turns before a 1 ms one fires.
async function waitFor(condition) {
  const deadline = performance.now() + 10_000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, `not met within 10 s: ${condition}`);
    await nextTurn();
  }
}

async function startSession(t, extension, settings = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-command-completion-cwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const faux = fauxProvider({ models: [{ id: "faux-command-completion" }] });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory(settings);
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
    model: faux.getModel("faux-command-completion"),
    sessionManager: SessionManager.inMemory(cwd),
    settingsManager,
    resourceLoader,
  });
  const completed = [];
  const failed = [];
  const replies = [];
  const events = [];
  const ends = [];
  const wrapper = new AgentSessionWrapper(session, {
    onAgentRunComplete: (sessionId, _name, runFailed, reply) => {
      completed.push(sessionId);
      failed.push(runFailed);
      replies.push(reply);
    },
  });
  t.after(() => wrapper.destroy());
  wrapper.start();
  wrapper.onEvent((event) => {
    events.push(event.type);
    if (event.type === "prompt_done" || event.type === "agent_settled") ends.push(event);
  });
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  return { faux, session, wrapper, completed, failed, replies, events, ends };
}

// pi reports a command "handled" once its handler returns, and pi.sendUserMessage()
// does not wait: the run a command asks for starts after that.
test("pi's handled extension commands announce only the runs they start (#1345)", async (t) => {
  const { faux, session, wrapper, completed, events } = await startSession(t, (pi) => {
    pi.registerCommand("ps-probe", { handler: async () => {} });
    pi.registerCommand("ask", { handler: async (args) => pi.sendUserMessage(args) });
  });
  const count = (type) => events.filter((event) => event === type).length;
  const settled = async (runs) => {
    await waitFor(() => count("agent_settled") === runs && !wrapper.isRunning());
    await nextTurn();
  };

  await wrapper.send({ type: "prompt", message: "/ps-probe" });
  await wrapper.send({ type: "prompt", message: "/ps-probe" });
  await waitFor(() => count("prompt_done") === 2 && !wrapper.isRunning());
  await nextTurn();
  assert.equal(count("agent_start"), 0);
  assert.deepEqual(completed, []);

  faux.setResponses([fauxAssistantMessage([fauxText("done")])]);
  await wrapper.send({ type: "prompt", message: "/ask fix the test" });
  await settled(1);
  assert.deepEqual(completed, [session.sessionId]);

  faux.setResponses([fauxAssistantMessage([fauxText("again")])]);
  await wrapper.send({ type: "prompt", message: "plain prompt" });
  await settled(2);
  assert.deepEqual(completed, [session.sessionId, session.sessionId]);
});

// A run that ends on an error is announced as one, on the push and on the events that end the
// page's run alike: the last reply decides, as in pi's program status, so a reply a retry
// replaced does not count, and the next prompt starts clean.
test("a run is announced as failed only when its last reply is an error", async (t) => {
  const { faux, wrapper, failed, ends } = await startSession(t, () => {}, { retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 } });
  const outcome = async (message) => {
    ends.length = 0;
    await wrapper.send({ type: "prompt", message });
    await waitFor(() => ends.some((event) => event.type === "prompt_done") && !wrapper.isRunning());
    await nextTurn();
    return ends.map(({ type, failed: endFailed }) => ({ type, failed: endFailed }));
  };
  const error = (errorMessage) => fauxAssistantMessage([], { stopReason: "error", errorMessage });

  faux.setResponses([error("401 Incorrect API key provided")]);
  assert.deepEqual(await outcome("refused"), [{ type: "agent_settled", failed: true }, { type: "prompt_done", failed: true }]);

  faux.setResponses([error("overloaded_error: Overloaded"), fauxAssistantMessage([fauxText("done")])]);
  assert.deepEqual(await outcome("retried"), [{ type: "agent_settled", failed: undefined }, { type: "prompt_done", failed: undefined }]);

  faux.setResponses([fauxAssistantMessage([fauxText("fine")])]);
  assert.deepEqual(await outcome("plain"), [{ type: "agent_settled", failed: undefined }, { type: "prompt_done", failed: undefined }]);
  assert.deepEqual(failed, [true, false, false]);
});

// The push and the page's own notification tell one completion, so both get the same words.
test("a finished run is announced with how its answer begins, on the push and the page's events alike", async (t) => {
  const { faux, wrapper, replies, ends } = await startSession(t, () => {});
  const run = async (message) => {
    ends.length = 0;
    await wrapper.send({ type: "prompt", message });
    await waitFor(() => ends.some((event) => event.type === "prompt_done") && !wrapper.isRunning());
    await nextTurn();
    return ends.map(({ type, reply }) => ({ type, reply }));
  };
  faux.setResponses([fauxAssistantMessage([fauxText("Done:\n\n- fixed **the login page**")])]);
  const reply = "Done: • fixed the login page";
  assert.deepEqual(await run("go"), [{ type: "agent_settled", reply }, { type: "prompt_done", reply }]);

  // Nothing said: not the last run's words.
  faux.setResponses([fauxAssistantMessage([])]);
  assert.deepEqual(await run("again"), [{ type: "agent_settled", reply: undefined }, { type: "prompt_done", reply: undefined }]);
  assert.deepEqual(replies, [reply, undefined]);
});

// A push names the session as its sidebar row does: the name, else the first user message on
// one line, a skill expansion as its command, cut to the row's 50 code points.
test("a push's title is the session's sidebar title", () => {
  const manager = SessionManager.inMemory("/tmp/project");
  assert.equal(runtimeNotificationTitle(undefined, manager), undefined, "a session with nothing in it has no title");
  manager.appendMessage({ role: "user", content: [{ type: "image", data: "AQID", mimeType: "image/png" }], timestamp: 1 });
  assert.equal(runtimeNotificationTitle(undefined, manager), undefined, "nor one whose only message is an image");
  manager.appendMessage({ role: "user", content: "帮我看一下运营后台的登录页面为什么在 Safari 上会闪一下，\n顺便把相关的样式整理一下，再检查移动端", timestamp: 2 });
  assert.equal(runtimeNotificationTitle(undefined, manager), "帮我看一下运营后台的登录页面为什么在 Safari 上会闪一下， 顺便把相关的样式整理一下，再检查…");
  assert.equal(runtimeNotificationTitle("Fix CI", manager), "Fix CI");

  const skill = SessionManager.inMemory("/tmp/project");
  skill.appendMessage({
    role: "user",
    content: '<skill name="demo" location="/skills/demo/SKILL.md">\nReferences are relative to /skills/demo.\n\nDo the demo.\n</skill>\n\nfast',
    timestamp: 1,
  });
  assert.equal(runtimeNotificationTitle(undefined, skill), "/skill:demo fast");
});
