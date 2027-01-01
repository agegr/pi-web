import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, getCurrentSystemPrompt } from "@earendil-works/pi-ai";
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
const { AgentSessionWrapper, startRpcSession } = await jiti.import("./rpc-manager.ts");
const exec = promisify(execFile);

async function createContextHarness(t, options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-web-subagent-context-")));
  const agentDir = join(root, "agent");
  const repoDir = join(root, "repo");
  const cwd = options.subdir ? join(repoDir, options.subdir) : repoDir;
  const worktreesDir = `${repoDir}-worktrees`;
  await mkdir(join(agentDir, "agents"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(worktreesDir, { recursive: true, force: true }));

  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });

  const faux = fauxProvider({ models: [{ id: "faux-model" }] });
  const originalCreate = ModelRuntime.create;
  ModelRuntime.create = async (...args) => {
    const runtime = await originalCreate.apply(ModelRuntime, args);
    runtime.registerNativeProvider(faux.provider);
    return runtime;
  };
  t.after(() => {
    ModelRuntime.create = originalCreate;
  });

  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime,
    settingsManager: SettingsManager.inMemory(),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
  });
  const { session: parentInner } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.create(cwd, join(agentDir, "sessions")),
    model: faux.getModel("faux-model"),
  });
  t.after(() => parentInner.dispose());

  const wrappers = new Map();
  const filePaths = new Map();
  const parent = {
    inner: parentInner,
    cwd,
    sessionFile: parentInner.sessionFile ?? join(agentDir, "parent.jsonl"),
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => {},
  };
  wrappers.set(parentInner.sessionId, parent);

  const controller = createSubagentController({
    getSession: (id) => wrappers.get(id),
    registerSession(inner, wrapperOptions) {
      const wrapper = new AgentSessionWrapper(inner, wrapperOptions);
      wrapper.start();
      if (!wrapper.isChatOnly()) wrapper.beginExtensionBinding();
      wrappers.set(inner.sessionId, wrapper);
      if (wrapper.sessionFile) filePaths.set(inner.sessionId, wrapper.sessionFile);
      t.after(async () => {
        if (wrapper.isAlive()) await wrapper.shutdown();
      });
      return wrapper;
    },
    reopenSession: async (id, sessionFile) => {
      const { session: reopened } = await startRpcSession(id, sessionFile);
      wrappers.set(id, reopened);
      t.after(async () => {
        if (reopened.isAlive()) await reopened.shutdown();
      });
      return reopened;
    },
    resolveSessionPath: async (id) => wrappers.get(id)?.sessionFile ?? filePaths.get(id) ?? null,
    invalidateSessionList() {},
    isBuiltInSubagentsEnabled: () => true,
  });

  function captureNextPrompt(reply = "done") {
    let captured;
    faux.setResponses([(context) => {
      captured = getCurrentSystemPrompt(context.messages);
      return fauxAssistantMessage([fauxText(reply)]);
    }]);
    return () => captured;
  }

  function captureNextRequest(reply = "done") {
    let captured;
    faux.setResponses([(context) => {
      captured = { system: getCurrentSystemPrompt(context.messages), messages: context.messages };
      return fauxAssistantMessage([fauxText(reply)]);
    }]);
    return () => captured;
  }

  return {
    agentDir,
    repoDir,
    cwd,
    faux,
    parentInner,
    wrappers,
    filePaths,
    controller,
    captureNextPrompt,
    captureNextRequest,
  };
}

test("append-mode subagents load global, ancestor and cwd context files without a trust gate on spawn and reopen (#1849)", async (t) => {
  const h = await createContextHarness(t, { subdir: "packages/web" });
  await writeFile(join(h.agentDir, "AGENTS.md"), "GLOBAL_AGENT_RULE_1849");
  await writeFile(join(h.agentDir, "APPEND_SYSTEM.md"), "GLOBAL_APPEND_SYSTEM_1849");
  await writeFile(join(h.repoDir, "AGENTS.md"), "MONOREPO_ROOT_RULE_1849");
  await writeFile(join(h.cwd, "CLAUDE.md"), "PACKAGE_CLAUDE_RULE_V1_1849");
  // Make the package folder require trust while leaving it untrusted: context files still load,
  // and passed `appendSystemPrompt` still suppresses APPEND_SYSTEM.md discovery.
  await mkdir(join(h.cwd, ".pi"), { recursive: true });
  await writeFile(join(h.cwd, ".pi", "APPEND_SYSTEM.md"), "PROJECT_APPEND_SYSTEM_1849");

  const readSpawnPrompt = h.captureNextPrompt("explored");
  const execution = await h.controller.extensionRuntime.start({
    parentContext: { sessionManager: h.parentInner.sessionManager },
    parentToolCallId: "spawn-explore",
    profile: "explore",
    task: "Inspect conventions.",
    description: "Inspect conventions",
  });
  const spawned = await execution.completion;
  assert.equal(spawned.status, "completed");

  const spawnPrompt = readSpawnPrompt();
  const globalIndex = spawnPrompt.indexOf("GLOBAL_AGENT_RULE_1849");
  const rootIndex = spawnPrompt.indexOf("MONOREPO_ROOT_RULE_1849");
  const pkgIndex = spawnPrompt.indexOf("PACKAGE_CLAUDE_RULE_V1_1849");
  assert.ok(globalIndex >= 0, "loads global agentDir AGENTS.md");
  assert.ok(rootIndex > globalIndex, "loads ancestor monorepo AGENTS.md after global");
  assert.ok(pkgIndex > rootIndex, "loads child cwd CLAUDE.md after ancestor");
  assert.ok(!spawnPrompt.includes("GLOBAL_APPEND_SYSTEM_1849"));
  assert.ok(!spawnPrompt.includes("PROJECT_APPEND_SYSTEM_1849"));

  const childWrapper = h.wrappers.get(spawned.sessionId);
  assert.equal(childWrapper.inner.settingsManager.isProjectTrusted(), false);
  await childWrapper.shutdown();

  await writeFile(join(h.cwd, "CLAUDE.md"), "PACKAGE_CLAUDE_RULE_V2_1849");
  const readReopenPrompt = h.captureNextPrompt("resumed after reopen");
  const resumed = await h.controller.extensionRuntime.resume({
    parentContext: { sessionManager: h.parentInner.sessionManager },
    parentToolCallId: "resume-explore",
    sessionId: spawned.sessionId,
    task: "Check updated conventions.",
    description: "Check updated conventions",
  });
  assert.equal((await resumed.completion).status, "completed");

  const reopenPrompt = readReopenPrompt();
  assert.ok(reopenPrompt.includes("GLOBAL_AGENT_RULE_1849"));
  assert.ok(reopenPrompt.includes("MONOREPO_ROOT_RULE_1849"));
  assert.ok(reopenPrompt.includes("PACKAGE_CLAUDE_RULE_V2_1849"));
  assert.ok(!reopenPrompt.includes("PACKAGE_CLAUDE_RULE_V1_1849"));
  assert.ok(!reopenPrompt.includes("GLOBAL_APPEND_SYSTEM_1849"));
  assert.ok(!reopenPrompt.includes("PROJECT_APPEND_SYSTEM_1849"));
});

test("isolated worktree subagents discover context files from their own worktree cwd on spawn and reopen (#1849)", async (t) => {
  const h = await createContextHarness(t);
  await writeFile(join(h.repoDir, "AGENTS.md"), "WORKTREE_COMMITTED_RULE_1849\n");
  for (const args of [
    ["init", "-q"],
    ["config", "user.email", "test@example.com"],
    ["config", "user.name", "Pi Web Test"],
    ["add", "AGENTS.md"],
    ["commit", "-qm", "initial"],
  ]) {
    await exec("git", ["-C", h.repoDir, ...args]);
  }
  // Dirty the main checkout after committing so its copy differs from the linked worktree's checkout.
  await writeFile(join(h.repoDir, "AGENTS.md"), "MAIN_UNCOMMITTED_RULE_1849\n");

  let spawnPrompt;
  let worktreePath;
  h.faux.setResponses([async (context) => {
    spawnPrompt = getCurrentSystemPrompt(context.messages);
    // Leave an untracked file before the turn ends so cleanup retains the worktree for RPC reopen.
    await writeFile(join(worktreePath, "keep-worktree.txt"), "keep");
    return fauxAssistantMessage([fauxText("isolated done")]);
  }]);

  const execution = await h.controller.extensionRuntime.start({
    parentContext: { sessionManager: h.parentInner.sessionManager },
    parentToolCallId: "spawn-isolated",
    profile: "general-purpose",
    isolation: "worktree",
    task: "Run in isolated worktree.",
    description: "Isolated run",
    onUpdate: (run) => { worktreePath ??= run.worktreePath; },
  });
  const worktreeChild = h.wrappers.get(execution.run.sessionId);

  const completed = await execution.completion;
  assert.equal(completed.status, "completed");
  assert.ok(spawnPrompt.includes("WORKTREE_COMMITTED_RULE_1849"));
  assert.ok(!spawnPrompt.includes("MAIN_UNCOMMITTED_RULE_1849"));

  const sessionFile = worktreeChild.sessionFile;
  await worktreeChild.shutdown();

  await writeFile(join(completed.worktreePath, "AGENTS.md"), "WORKTREE_EDITED_RULE_1849\n");
  const { session: reopened } = await startRpcSession(completed.sessionId, sessionFile);
  t.after(async () => {
    if (reopened.isAlive()) await reopened.shutdown();
  });
  await reopened.waitUntilReady();

  const readReopenPrompt = h.captureNextPrompt("reopened isolated");
  await reopened.inner.prompt("Check worktree rules again.");
  const reopenPrompt = readReopenPrompt();
  assert.ok(reopenPrompt.includes("WORKTREE_EDITED_RULE_1849"));
  assert.ok(!reopenPrompt.includes("MAIN_UNCOMMITTED_RULE_1849"));
});

test("chat-only and replace-mode subagents keep their exact system prompt and load no context files on spawn and reopen (#1849)", async (t) => {
  const h = await createContextHarness(t);
  await writeFile(join(h.agentDir, "AGENTS.md"), "GLOBAL_MUST_NOT_LOAD_1849");
  await writeFile(join(h.agentDir, "SYSTEM.md"), "GLOBAL_SYSTEM_FILE_1849");
  await writeFile(join(h.cwd, "AGENTS.md"), "PROJECT_MUST_NOT_LOAD_1849");
  await writeFile(join(h.cwd, "CLAUDE.md"), "CLAUDE_MUST_NOT_LOAD_1849");

  await writeFile(join(h.agentDir, "agents", "chat-reviewer.md"), [
    "---",
    "description: Chat-only reviewer.",
    "tools: none",
    "load_skills: false",
    "load_extensions: false",
    "---",
    "EXACT_CHAT_ONLY_PROFILE_1849",
  ].join("\n"));
  await writeFile(join(h.agentDir, "agents", "replace-worker.md"), [
    "---",
    "description: Replace-mode worker.",
    "tools: read",
    "load_skills: false",
    "load_extensions: false",
    "prompt_mode: replace",
    "---",
    "EXACT_REPLACE_PROFILE_1849",
  ].join("\n"));

  for (const [profile, expectedPrompt] of [
    ["chat-reviewer", "EXACT_CHAT_ONLY_PROFILE_1849"],
    ["replace-worker", "EXACT_REPLACE_PROFILE_1849"],
  ]) {
    await t.test(profile, async (st) => {
      const readSpawnPrompt = h.captureNextPrompt("first");
      const execution = await h.controller.extensionRuntime.start({
        parentContext: { sessionManager: h.parentInner.sessionManager },
        parentToolCallId: `spawn-${profile}`,
        profile,
        task: "Inspect.",
        description: `Run ${profile}`,
      });
      const completed = await execution.completion;
      assert.equal(completed.status, "completed");
      assert.equal(readSpawnPrompt(), expectedPrompt);

      const child = h.wrappers.get(completed.sessionId);
      assert.deepEqual(child.inner.resourceLoader.getAgentsFiles().agentsFiles, []);
      assert.equal(child.inner.resourceLoader.getSystemPrompt(), undefined);
      const sessionFile = child.sessionFile;
      await child.shutdown();

      if (profile === "chat-reviewer") {
        // Also cover legacy Chat-only snapshots recorded before `exactSystemPrompt` was persisted.
        const raw = await readFile(sessionFile, "utf8");
        const legacy = raw.split("\n").filter(Boolean).map((line) => {
          const entry = JSON.parse(line);
          if (entry.customType === "pi-web:subagent") delete entry.data.resourceSnapshot.exactSystemPrompt;
          return JSON.stringify(entry);
        }).join("\n") + "\n";
        await writeFile(sessionFile, legacy);
      }

      const { session: reopened } = await startRpcSession(completed.sessionId, sessionFile);
      st.after(async () => {
        if (reopened.isAlive()) await reopened.shutdown();
      });
      await reopened.waitUntilReady();
      assert.deepEqual(reopened.inner.resourceLoader.getAgentsFiles().agentsFiles, []);
      assert.equal(reopened.inner.resourceLoader.getSystemPrompt(), undefined);

      const readReopenPrompt = h.captureNextPrompt("second");
      await reopened.inner.prompt("Inspect again.");
      assert.equal(readReopenPrompt(), expectedPrompt);
    });
  }
});

test("inherit_context reaches the child with the parent's latest turn in append and replace mode (#2005)", async (t) => {
  for (const [name, mode, size, withShell] of [
    ["append-short", "append", 100],
    ["append-long", "append", 120_000],
    ["replace-short", "replace", 100],
    ["append-shell", "append", 100, true],
    ["replace-shell", "replace", 100, true],
  ]) {
    await t.test(name, async (st) => {
      const h = await createContextHarness(st);
      // Replace mode still loads no context files when it inherits the parent's conversation.
      await writeFile(join(h.cwd, "AGENTS.md"), "CWD_AGENTS_RULE_2005");
      await writeFile(join(h.agentDir, "agents", "probe.md"), [
        "---",
        "description: Context inheritance probe.",
        "tools: read",
        "load_skills: false",
        "load_extensions: false",
        "inherit_context: true",
        `prompt_mode: ${mode}`,
        "---",
        "PROFILE_MARKER_2005",
      ].join("\n"));
      const marker = `LATEST_USER_${name}`;
      // The parent's own prompt (its context files, tool schemas) is never part of the copy.
      h.parentInner.sessionManager.appendMessage({
        role: "system", content: `PARENT_SYSTEM_${"x".repeat(size)}`, timestamp: Date.now(),
      });
      h.parentInner.sessionManager.appendMessage({
        role: "user", content: [{ type: "text", text: `OLD_USER_${"y".repeat(size)}` }], timestamp: Date.now(),
      });
      h.parentInner.sessionManager.appendMessage({
        role: "user", content: [{ type: "text", text: marker }], timestamp: Date.now(),
      });
      if (withShell) {
        h.parentInner.recordBashResult("npm test", {
          output: `LOG_START${"x".repeat(50_000)}LOG_END`, exitCode: 1, cancelled: false, truncated: false,
        });
      }

      const readRequest = h.captureNextRequest();
      const execution = await h.controller.extensionRuntime.start({
        parentContext: { sessionManager: h.parentInner.sessionManager },
        parentToolCallId: `probe-${name}`,
        profile: "probe",
        task: "Perform offline probe.",
        description: name,
      });
      const result = await execution.completion;
      assert.equal(result.status, "completed");
      const request = readRequest();
      assert.ok(request, "the faux provider receives the child's request");
      const sent = JSON.stringify(request.messages);
      assert.ok(sent.includes(marker), "the parent's latest user message reaches the child");
      if (withShell) {
        assert.ok(sent.includes("LOG_START") && sent.includes("LOG_END"), "the child sees both ends of the command output");
      }
      assert.ok(!sent.includes("PARENT_SYSTEM_"), "the parent's system messages are left out");
      assert.equal(sent.includes("Parent context truncated"), name === "append-long");
      assert.equal(sent.includes("OLD_USER_"), name !== "append-long", "over the budget the oldest message is cut, not the newest");
      if (mode === "replace") {
        assert.equal(request.system, "PROFILE_MARKER_2005", "the exact prompt stays the profile body");
        assert.ok(!sent.includes("CWD_AGENTS_RULE_2005"));
      } else {
        assert.ok(request.system.includes("CWD_AGENTS_RULE_2005"));
      }
      await h.wrappers.get(result.sessionId).shutdown();
    });
  }
});
