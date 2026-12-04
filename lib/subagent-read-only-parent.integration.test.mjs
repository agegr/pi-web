import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createSubagentController } = await jiti.import("./subagent-runtime.ts");
const { appendSessionToolSelection } = await jiti.import("./session-tool-selection.ts");

// A session pinned to the Read-only preset can still call `Agent`, and the
// built-in general-purpose profile gives the child `bash`, `edit` and `write`.
test("a Read-only session refuses a subagent that can write, and runs a read-only one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-read-only-"));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  const sessions = new Map();
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
    modelRuntime.registerNativeProvider(faux.provider);
    const services = await createAgentSessionServices({
      cwd: dir, agentDir: dir, modelRuntime, settingsManager: SettingsManager.inMemory(),
      resourceLoaderOptions: { noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true },
    });
    const { session: parent } = await createAgentSessionFromServices({
      services, sessionManager: SessionManager.create(dir, join(dir, "sessions")), model: faux.getModel("faux-model"),
    });
    appendSessionToolSelection(parent.sessionManager, ["read", "grep", "find", "ls"]);
    parent.setActiveToolsByName(["read", "grep", "find", "ls"]);
    const registerSession = (inner) => {
      const wrapper = {
        inner, cwd: dir, sessionFile: inner.sessionFile ?? "", isAlive: () => true,
        isRunning: () => inner.isStreaming, waitUntilReady: async () => {},
      };
      sessions.set(inner.sessionId, wrapper);
      return wrapper;
    };
    registerSession(parent);
    const controller = createSubagentController({
      getSession: (id) => sessions.get(id), registerSession,
      resolveSessionPath: async (id) => sessions.get(id)?.sessionFile ?? null,
      reopenSession: async () => { throw new Error("The fixture must use its live session."); },
      invalidateSessionList() {}, isBuiltInSubagentsEnabled: () => true,
    });
    const target = join(dir, "written-by-child.txt");
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("write", { path: target, content: "changed" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("DONE")]),
    ]);
    const execution = await controller.extensionRuntime.start({
      parentContext: { sessionManager: parent.sessionManager }, parentToolCallId: "fixture-call",
      profile: "general-purpose", task: "Write the file.", description: "Read-only parent", runInBackground: false,
    }).catch((error) => ({ refused: error }));
    if (execution.completion) await execution.completion;
    assert.equal(existsSync(target), false, "the child of a Read-only session wrote a file");
    assert.match(String(execution.refused?.message), /read-only tool selection.*"general-purpose".*"explore" or "plan"/s);

    // A read-only profile still runs.
    faux.setResponses([fauxAssistantMessage([fauxText("FOUND")])]);
    const explore = await controller.extensionRuntime.start({
      parentContext: { sessionManager: parent.sessionManager }, parentToolCallId: "fixture-call-2",
      profile: "explore", task: "Look around.", description: "Read-only child", runInBackground: false,
    });
    const result = await explore.completion;
    assert.equal(result.status, "completed");
  } finally {
    for (const { inner } of sessions.values()) inner.dispose();
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    await rm(dir, { recursive: true, force: true });
  }
});
