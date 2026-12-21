import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const exec = promisify(execFile);
const jiti = createJiti(import.meta.url);
const { createSubagentController } = await jiti.import("./subagent-runtime.ts");
const { appendSessionToolSelection } = await jiti.import("./session-tool-selection.ts");
const { allowFileRoot, getAllowedFileRoots, isFilePathAllowed } = await jiti.import("./file-access.ts");

async function git(cwd, ...args) {
  const { stdout } = await exec("git", ["-C", cwd, ...args]);
  return stdout.trim();
}

async function createRepoFixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "pi-web-subagent-wt-guards-")));
  const repo = join(base, "monorepo");
  const worktrees = `${repo}-worktrees`;
  const subdir = join(repo, "packages", "app");
  const siblingSecret = join(repo, "packages", "secret");
  const agentDir = join(base, "agent");
  t.after(() => rm(base, { recursive: true, force: true }));
  t.after(() => rm(worktrees, { recursive: true, force: true }));

  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
  });

  await mkdir(subdir, { recursive: true });
  await mkdir(siblingSecret, { recursive: true });
  await mkdir(join(agentDir, "agents"), { recursive: true });
  await writeFile(join(subdir, "index.ts"), "export const app = 1;\n");
  await writeFile(join(siblingSecret, "secret.txt"), "top-secret\n");
  await writeFile(
    join(agentDir, "agents", "isolated-reader.md"),
    "---\ndescription: Isolated read-only profile\ntools: read\nisolation: worktree\n---\nInspect files.\n",
  );
  await writeFile(
    join(agentDir, "agents", "no-isolation-reader.md"),
    "---\ndescription: Non-isolated read-only profile\ntools: read\nisolation: off\n---\nInspect files.\n",
  );

  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "config", "user.email", "test@example.com");
  await git(repo, "config", "user.name", "Pi Web Test");
  await git(repo, "add", ".");
  await git(repo, "commit", "-qm", "initial");

  return { base, repo, worktrees, subdir, siblingSecret, agentDir };
}

async function createParentController(t, { cwd, agentDir, readOnly = false }) {
  const faux = fauxProvider({ models: [{ id: "faux-model" }] });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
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
  const { session: parent } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.create(cwd, join(agentDir, "sessions")),
    model: faux.getModel("faux-model"),
  });
  if (readOnly) {
    appendSessionToolSelection(parent.sessionManager, ["read", "grep", "find", "ls"]);
    parent.setActiveToolsByName(["read", "grep", "find", "ls"]);
  }
  const sessions = new Map();
  const registerSession = (inner) => {
    const wrapper = {
      inner,
      cwd,
      sessionFile: inner.sessionFile ?? "",
      isAlive: () => true,
      isRunning: () => inner.isStreaming,
      waitUntilReady: async () => {},
    };
    sessions.set(inner.sessionId, wrapper);
    return wrapper;
  };
  registerSession(parent);
  t.after(() => {
    for (const { inner } of sessions.values()) inner.dispose();
  });
  const controller = createSubagentController({
    getSession: (id) => sessions.get(id),
    registerSession,
    resolveSessionPath: async (id) => sessions.get(id)?.sessionFile ?? null,
    reopenSession: async () => { throw new Error("unused"); },
    invalidateSessionList() {},
    isBuiltInSubagentsEnabled: () => true,
  });
  return { faux, parent, controller };
}

test("subagent worktree isolation refuses repository subdirectories without widening file access or creating branches", async (t) => {
  const { repo, worktrees, subdir, siblingSecret, agentDir } = await createRepoFixture(t);
  globalThis.__piAllowedFileRoots?.clear();
  allowFileRoot(subdir);

  const { faux, parent, controller } = await createParentController(t, { cwd: subdir, agentDir });
  faux.setResponses([fauxAssistantMessage([fauxText("done")])]);

  // Refused when requested per-call.
  await assert.rejects(
    controller.extensionRuntime.start({
      parentContext: { sessionManager: parent.sessionManager },
      parentToolCallId: "call-subdir-req",
      profile: "general-purpose",
      task: "Inspect repo.",
      description: "Subdir isolation",
      isolation: "worktree",
    }),
    /repository or worktree root/i,
  );

  // Refused when configured by the profile's `isolation: worktree`.
  await assert.rejects(
    controller.extensionRuntime.start({
      parentContext: { sessionManager: parent.sessionManager },
      parentToolCallId: "call-subdir-profile",
      profile: "isolated-reader",
      task: "Inspect repo.",
      description: "Subdir profile isolation",
    }),
    /repository or worktree root/i,
  );

  assert.equal(existsSync(worktrees), false, "no worktree directory should be created");
  const branches = (await git(repo, "branch", "--list", "pi-web-agent-*")).split("\n").filter(Boolean);
  assert.deepEqual(branches, [], "no subagent branch should be created");

  const roots = await getAllowedFileRoots();
  assert.equal(isFilePathAllowed(subdir, roots), true);
  assert.equal(isFilePathAllowed(repo, roots), false, "enclosing repo must stay outside allowed roots");
  assert.equal(isFilePathAllowed(siblingSecret, roots), false, "sibling dir must stay outside allowed roots");
  assert.equal(isFilePathAllowed(worktrees, roots), false, "worktree base dir must stay outside allowed roots");
});

test("read-only parent session refuses worktree isolation even for read-only profiles", async (t) => {
  const { repo, worktrees, agentDir } = await createRepoFixture(t);
  const { faux, parent, controller } = await createParentController(t, { cwd: repo, agentDir, readOnly: true });

  // Refused for per-call isolation: "worktree" on a read-only profile.
  await assert.rejects(
    controller.extensionRuntime.start({
      parentContext: { sessionManager: parent.sessionManager },
      parentToolCallId: "call-ro-req",
      profile: "explore",
      task: "Explore.",
      description: "RO worktree",
      isolation: "worktree",
    }),
    /read-only tool selection.*worktree/i,
  );

  // Refused for profile-level isolation: worktree on a read-only profile.
  await assert.rejects(
    controller.extensionRuntime.start({
      parentContext: { sessionManager: parent.sessionManager },
      parentToolCallId: "call-ro-profile",
      profile: "isolated-reader",
      task: "Explore.",
      description: "RO profile worktree",
    }),
    /read-only tool selection.*worktree/i,
  );

  assert.equal(existsSync(worktrees), false, "no worktree directory should be created");
  const branches = (await git(repo, "branch", "--list", "pi-web-agent-*")).split("\n").filter(Boolean);
  assert.deepEqual(branches, [], "no subagent branch should be created");

  // Read-only profile with `isolation: off` ignores request isolation and still runs without creating a worktree.
  faux.setResponses([fauxAssistantMessage([fauxText("OK")])]);
  const offRun = await controller.extensionRuntime.start({
    parentContext: { sessionManager: parent.sessionManager },
    parentToolCallId: "call-ro-off",
    profile: "no-isolation-reader",
    task: "Explore.",
    description: "RO isolation off",
    isolation: "worktree",
  });
  assert.equal((await offRun.completion).status, "completed");
  assert.equal(existsSync(worktrees), false);

  // Normal (writable) parent at repository root still runs worktree isolation.
  const writable = await createParentController(t, { cwd: repo, agentDir, readOnly: false });
  writable.faux.setResponses([fauxAssistantMessage([fauxText("ISOLATED_OK")])]);
  const isolated = await writable.controller.extensionRuntime.start({
    parentContext: { sessionManager: writable.parent.sessionManager },
    parentToolCallId: "call-root-ok",
    profile: "explore",
    task: "Explore.",
    description: "Root worktree",
    isolation: "worktree",
  });
  const result = await isolated.completion;
  assert.equal(result.status, "completed");
  assert.ok(result.worktreePath?.startsWith(worktrees));
});
