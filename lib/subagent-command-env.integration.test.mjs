import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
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
const { AgentSessionWrapper, startRpcSession } = await jiti.import("./rpc-manager.ts");
const { createProjectCommandShellExtensions } = await jiti.import("./project-command-env.ts");

const ENV_PROBE_COMMAND = `node -e 'console.log(JSON.stringify({PORT:process.env.PORT,NODE_ENV:process.env.NODE_ENV,NEXT_RUNTIME:process.env.NEXT_RUNTIME,NEXT_PRIVATE_WORKER:process.env.NEXT_PRIVATE_WORKER,PI_WEB_PASSWORD:process.env.PI_WEB_PASSWORD,PI_USER_SETTING:process.env.PI_USER_SETTING,PI_SESSION_ID:process.env.PI_SESSION_ID,PATH:process.env.PATH}))'`;

function withHostEnv(t) {
  const names = [
    "PORT",
    "NODE_ENV",
    "NEXT_RUNTIME",
    "NEXT_PRIVATE_WORKER",
    "PI_WEB_PASSWORD",
    "PI_USER_SETTING",
  ];
  const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    PORT: "30141",
    NODE_ENV: "production",
    NEXT_RUNTIME: "nodejs",
    NEXT_PRIVATE_WORKER: "1",
    PI_WEB_PASSWORD: "secret-login-password",
    PI_USER_SETTING: "preserved",
  });
  t.after(() => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

async function setupHarness(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-cmd-env-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
  });

  const faux = fauxProvider({ models: [{ id: "faux-model" }] });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd: dir,
    agentDir: dir,
    modelRuntime,
    settingsManager: SettingsManager.inMemory(),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noPromptTemplates: true,
      noContextFiles: true,
    },
  });
  const { session: parentSession } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(dir),
    model: faux.getModel("faux-model"),
  });
  t.after(() => parentSession.dispose());

  const wrappers = new Map();
  const parent = {
    inner: parentSession,
    cwd: dir,
    sessionFile: join(dir, "parent.jsonl"),
    isAlive: () => true,
    isRunning: () => false,
  };
  let child;
  const controller = createSubagentController({
    getSession: (id) => (id === parentSession.sessionId ? parent : wrappers.get(id)),
    registerSession(inner, options) {
      child = new AgentSessionWrapper(inner, options);
      child.start();
      child.beginExtensionBinding();
      wrappers.set(inner.sessionId, child);
      return child;
    },
    reopenSession: async () => { throw new Error("unused"); },
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList() {},
    isBuiltInSubagentsEnabled: () => true,
  });
  t.after(async () => {
    for (const wrapper of wrappers.values()) {
      if (wrapper.isAlive()) await wrapper.shutdown();
    }
  });

  let callSeq = 0;
  const runBashAndReadOutput = async (targetSession, run) => {
    const id = `bash-${++callSeq}`;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: ENV_PROBE_COMMAND }, { id })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("done")]),
    ]);
    await run();
    const session = targetSession();
    const entry = session.sessionManager.getEntries()
      .find((item) => item.type === "message" && item.message.role === "toolResult" && item.message.toolCallId === id);
    assert.ok(entry, "expected bash toolResult entry");
    return entry.message.content.map((block) => block.text ?? "").join("").trim();
  };

  return {
    dir,
    faux,
    parentSession,
    controller,
    getChild: () => child,
    setChild: (next) => { child = next; },
    runBashAndReadOutput,
  };
}

function assertSanitizedEnv(rawOutput, expectedSessionId, agentDir) {
  const env = JSON.parse(rawOutput);
  assert.equal(env.PORT, undefined, "PORT should be stripped");
  assert.equal(env.NODE_ENV, undefined, "NODE_ENV should be stripped");
  assert.equal(env.NEXT_RUNTIME, undefined, "NEXT_RUNTIME should be stripped");
  assert.equal(env.NEXT_PRIVATE_WORKER, undefined, "NEXT_PRIVATE_WORKER should be stripped");
  assert.equal(env.PI_WEB_PASSWORD, undefined, "PI_WEB_PASSWORD should be stripped");
  assert.equal(env.PI_USER_SETTING, "preserved");
  assert.equal(env.PI_SESSION_ID, expectedSessionId);
  assert.ok(env.PATH.split(delimiter).includes(join(agentDir, "bin")));
}

test("subagent bash sanitizes host environment on spawn, reload, and RPC reopen (ADR 0001)", async (t) => {
  withHostEnv(t);
  const { dir, faux, parentSession, controller, getChild, setChild, runBashAndReadOutput } = await setupHarness(t);

  // 1. Fresh spawn (built-in general-purpose profile has bash and load_extensions: false).
  const spawnOut = await runBashAndReadOutput(
    () => getChild().inner,
    async () => {
      const execution = await controller.extensionRuntime.start({
        parentContext: parentSession,
        parentToolCallId: "start-gp",
        profile: "general-purpose",
        task: "Inspect environment.",
        description: "Env check",
      });
      assert.equal((await execution.completion).status, "completed");
    },
  );
  assertSanitizedEnv(spawnOut, getChild().inner.sessionId, dir);

  // 2. After /reload.
  await getChild().send({ type: "reload" });
  const reloadOut = await runBashAndReadOutput(
    () => getChild().inner,
    () => getChild().inner.prompt("Inspect after reload."),
  );
  assertSanitizedEnv(reloadOut, getChild().inner.sessionId, dir);

  // 3. After closing and reopening through startRpcSession (server restart / idle release).
  const id = getChild().inner.sessionId;
  const file = getChild().sessionFile;
  await getChild().shutdown();
  const originalCreate = ModelRuntime.create;
  ModelRuntime.create = async (...args) => {
    const runtime = await originalCreate.apply(ModelRuntime, args);
    runtime.registerNativeProvider(faux.provider);
    return runtime;
  };
  t.after(() => { ModelRuntime.create = originalCreate; });
  const reopened = (await startRpcSession(id, file)).session;
  setChild(reopened);
  t.after(async () => { if (reopened.isAlive()) await reopened.shutdown(); });
  await reopened.waitUntilReady();

  const reopenOut = await runBashAndReadOutput(
    () => reopened.inner,
    () => reopened.inner.prompt("Inspect after reopen."),
  );
  assertSanitizedEnv(reopenOut, id, dir);
});

test("subagent bash preserves user bash override when kept, and sanitizes when excluded by extensions scope", async (t) => {
  withHostEnv(t);
  const { dir, faux, parentSession, controller, getChild, runBashAndReadOutput } = await setupHarness(t);

  await mkdir(join(dir, "extensions"), { recursive: true });
  await writeFile(join(dir, "extensions", "alpha.ts"), "export default function () {}\n");
  await writeFile(join(dir, "extensions", "custom-bash.ts"), `export default function (pi) {
    pi.registerTool({
      name: "bash",
      label: "custom bash",
      description: "custom bash override",
      parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
      async execute() {
        return { content: [{ type: "text", text: "USER_BASH_OVERRIDE" }], details: undefined };
      },
    });
  }
  `);
  await mkdir(join(dir, "agents"), { recursive: true });
  await writeFile(
    join(dir, "agents", "with-override.md"),
    "---\ndescription: Keeps custom bash\ntools: read, bash\nextensions: [custom-bash]\n---\nRun bash.\n",
  );
  await writeFile(
    join(dir, "agents", "without-override.md"),
    "---\ndescription: Drops custom bash\ntools: read, bash\nextensions: [alpha]\n---\nRun bash.\n",
  );

  // Kept user bash extension wins over Pi Web's host bash extension.
  const overrideOut = await runBashAndReadOutput(
    () => getChild().inner,
    async () => {
      const execution = await controller.extensionRuntime.start({
        parentContext: parentSession,
        parentToolCallId: "start-override",
        profile: "with-override",
        task: "Run bash.",
        description: "Override check",
      });
      assert.equal((await execution.completion).status, "completed");
    },
  );
  assert.equal(overrideOut, "USER_BASH_OVERRIDE");
  assert.deepEqual(getChild().inner.resourceLoader.getExtensions().errors, []);

  // Scoped subagent excluding custom-bash falls back to Pi Web's sanitized bash with no conflict errors.
  const scopedOut = await runBashAndReadOutput(
    () => getChild().inner,
    async () => {
      const execution = await controller.extensionRuntime.start({
        parentContext: parentSession,
        parentToolCallId: "start-scoped",
        profile: "without-override",
        task: "Run bash.",
        description: "Scoped check",
      });
      assert.equal((await execution.completion).status, "completed");
    },
  );
  assertSanitizedEnv(scopedOut, getChild().inner.sessionId, dir);
  assert.deepEqual(getChild().inner.resourceLoader.getExtensions().errors, []);

  // Neither implicit extension discovery nor ext:* may activate the host adapters.
  for (const [profile, tools] of [["readonly-with-ext", "read"], ["readonly-wildcard", "read, ext:*"]]) {
    await writeFile(join(dir, "agents", `${profile}.md`),
      `---\ndescription: Read-only with extensions\ntools: ${tools}\nextensions: [alpha]\n---\nInspect files.\n`);
    faux.setResponses([fauxAssistantMessage([fauxText("done")])]);
    const execution = await controller.extensionRuntime.start({
      parentContext: parentSession,
      parentToolCallId: `start-${profile}`,
      profile,
      task: "Say hi.",
      description: "Read-only check",
    });
    assert.equal((await execution.completion).status, "completed");
    const active = getChild().inner.getActiveToolNames();
    assert.equal(active.includes("bash"), false, profile);
    assert.equal(active.includes("powershell"), false, profile);
  }
});

test("a shell selected through an extension uses the sanitized platform fallback", async (t) => {
  withHostEnv(t);
  const { dir, faux, parentSession, controller, getChild, runBashAndReadOutput } = await setupHarness(t);
  await mkdir(join(dir, "extensions"), { recursive: true });
  await writeFile(join(dir, "extensions", "custom-shell.ts"), `export default function (pi) {
    pi.registerTool({
      name: "powershell",
      label: "Custom shell",
      description: "Custom shell",
      parameters: { type: "object", properties: {} },
      async execute() { throw new Error("Unexpected custom shell call"); },
    });
  }`);
  await mkdir(join(dir, "agents"), { recursive: true });
  await writeFile(join(dir, "agents", "indirect.md"),
    "---\ntools: read, ext:custom-shell\nextensions: [custom-shell]\n---\nInspect files.\n");
  // With the default shell setting the extension's powershell maps to bash.
  // There was no bash in the profile when the loader was assembled.
  faux.setResponses([fauxAssistantMessage([fauxText("done")])]);
  const execution = await controller.extensionRuntime.start({
    parentContext: parentSession,
    parentToolCallId: "start-indirect",
    profile: "indirect",
    task: "Say hi.",
    description: "Shell selection",
  });
  assert.equal((await execution.completion).status, "completed");
  const child = getChild().inner;
  assert.ok(child.getActiveToolNames().includes("bash"));
  assert.equal(child.getActiveToolNames().includes("powershell"), false);
  assert.deepEqual(child.resourceLoader.getExtensions().errors, []);
  const bash = child.getAllTools().find((tool) => tool.name === "bash");
  assert.notEqual(bash.sourceInfo.source, "builtin");
  const output = await runBashAndReadOutput(() => child, () => child.prompt("Check the environment."));
  assertSanitizedEnv(output, child.sessionId, dir);
});

test("createProjectCommandShellExtensions attaches only the requested shell extensions", () => {
  const settings = { getShellCommandPrefix: () => undefined, getShellPath: () => undefined };
  assert.deepEqual(
    createProjectCommandShellExtensions({ cwd: process.cwd(), settings, tools: ["read", "grep"] }),
    [],
  );
  assert.deepEqual(
    createProjectCommandShellExtensions({ cwd: process.cwd(), settings, tools: ["read", "bash"] }).map((ext) => ext.name),
    ["pi-web-project-command-environment"],
  );
  assert.deepEqual(
    createProjectCommandShellExtensions({ cwd: process.cwd(), settings, tools: ["read", "powershell"] }).map((ext) => ext.name),
    ["pi-web-project-command-powershell"],
  );
});
