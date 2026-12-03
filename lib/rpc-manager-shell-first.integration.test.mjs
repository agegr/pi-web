import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// pi writes a session's file only once it holds a user or assistant message. A
// session that starts with a `!` command has neither, so the wrapper writes the
// file itself (`persistBashOnlySession()`), and pi must then append to it: had
// pi kept thinking the file unwritten, its first message would open it with
// "wx", fail with EEXIST, and the session would never save again.

const agentDir = await mkdtemp(join(tmpdir(), "pi-web-shell-first-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
test.after(() => rm(agentDir, { recursive: true, force: true }));
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function fileEntries(path) {
  return readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

test("a session that starts with a ! command is written then, and its later messages are appended to that file", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-shell-first-cwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const faux = fauxProvider({ models: [{ id: "faux-shell-first" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({});
  const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await resourceLoader.reload();
  // Its folder does not exist yet: pi creates it only with the first write.
  const sessionManager = SessionManager.create(cwd, join(cwd, "sessions"));
  const { session } = await createAgentSession({ cwd, agentDir, modelRuntime, model: faux.getModel("faux-shell-first"), sessionManager, settingsManager, resourceLoader });
  const wrapper = new AgentSessionWrapper(session);
  t.after(() => wrapper.destroy());
  wrapper.start();
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();

  const file = sessionManager.getSessionFile();
  assert.equal(existsSync(file), false);
  await wrapper.send({ type: "bash", command: "echo shell-first" });
  assert.ok(existsSync(file), "the command's session is written");
  assert.ok(fileEntries(file).some((entry) => entry.type === "message" && entry.message.role === "bashExecution"));

  faux.setResponses([fauxAssistantMessage([fauxText("reply")])]);
  await wrapper.send({ type: "prompt", message: "after the command" });
  for (let i = 0; i < 300 && (wrapper.isRunning() || !session.isIdle); i += 1) await tick();

  const entries = fileEntries(file);
  assert.equal(entries.filter((entry) => entry.type === "session").length, 1, "one header");
  const roles = entries.filter((entry) => entry.type === "message").map((entry) => entry.message.role);
  assert.deepEqual(roles.filter((role) => role !== "system"), ["bashExecution", "user", "assistant"]);
  // The file is what pi holds: nothing was lost to a failed first write.
  assert.deepEqual(entries.map((entry) => entry.id), [sessionManager.getHeader().id, ...sessionManager.getEntries().map((entry) => entry.id)]);
});
