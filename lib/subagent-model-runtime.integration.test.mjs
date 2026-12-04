import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxProvider, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// A child runs on its parent's model runtime: the parent's model may come from a provider only
// the parent's extensions registered (the faux provider stands for one here), which a child that
// loads no extensions could not register itself. A child reopened to resume it, its wrapper
// released meanwhile, must find the same model.
test("a resumed child whose wrapper was released keeps the parent's model", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "subagent-model-runtime-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousDir; });

  const faux = fauxProvider({ models: [{ id: "parent-only-model" }] });
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, modelRuntime, settingsManager: SettingsManager.inMemory(),
    resourceLoaderOptions: { noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true } });
  const { session: parentSession } = await createAgentSessionFromServices({ services, sessionManager: SessionManager.inMemory(dir), model: faux.getModel("parent-only-model") });
  t.after(() => parentSession.dispose());

  const jiti = createJiti(import.meta.url);
  const { createSubagentController } = await jiti.import("./subagent-runtime.ts");
  const { AgentSessionWrapper, startRpcSession } = await jiti.import("./rpc-manager.ts");
  const parentId = parentSession.sessionId;
  const wrappers = new Map();
  const parent = { inner: parentSession, cwd: dir, sessionFile: join(dir, "parent.jsonl"), isAlive: () => true, isRunning: () => false };
  let child;
  const controller = createSubagentController({
    getSession: (id) => id === parentId ? parent : wrappers.get(id),
    registerSession(inner, options) {
      child = new AgentSessionWrapper(inner, options);
      child.start(); child.beginExtensionBinding(); wrappers.set(inner.sessionId, child);
    },
    // As the server's own dependencies do (lib/rpc-manager.ts).
    reopenSession: async (id, file, options) => {
      child = (await startRpcSession(id, file, undefined, options)).session;
      wrappers.set(id, child);
      return child;
    },
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList() {}, isBuiltInSubagentsEnabled: () => true,
  });
  t.after(async () => { if (child?.isAlive()) await child.shutdown(); });

  faux.setResponses([fauxAssistantMessage([fauxText("first")])]);
  const execution = await controller.extensionRuntime.start({ parentContext: parentSession, parentToolCallId: "start", profile: "general-purpose", task: "work", description: "work" });
  assert.equal((await execution.completion).status, "completed");
  assert.equal(child.inner.model?.id, "parent-only-model");

  // Idle release (or a restart) closes the child's wrapper; resume reopens it from its file.
  await child.shutdown();
  faux.setResponses([fauxAssistantMessage([fauxText("again")])]);
  const resumed = await controller.extensionRuntime.resume({ parentContext: parentSession, parentToolCallId: "resume", sessionId: execution.run.sessionId, task: "again", description: "again" });
  const result = await resumed.completion;
  assert.equal(child.inner.model?.id, "parent-only-model");
  assert.equal(result.status, "completed", result.error);
  assert.equal(result.result, "again");
});
