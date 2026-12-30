import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { createJiti } from "jiti";

const testRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-live-refs-")));
const outsideRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-live-outside-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = path.join(testRoot, "agent");

test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  fs.rmSync(testRoot, { recursive: true, force: true });
  fs.rmSync(outsideRoot, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");
const {
  cacheSessionPath,
  invalidateSessionManagerCache,
  invalidateSessionPathCache,
} = await jiti.import("./session-reader.ts");
const {
  isBashOutputPathReferencedBySession,
  isFilePathReferencedBySession,
} = await jiti.import("./session-file-references.ts");
const { allowFileRoot } = await jiti.import("./allowed-roots.ts");
const { GET: getFileRoute } = await jiti.import("../app/api/files/[...path]/route.ts");
const { GET: getBashOutputRoute } = await jiti.import("../app/api/agent/[id]/bash-output/route.ts");

const projectDir = path.join(testRoot, "project");
fs.mkdirSync(projectDir, { recursive: true });
allowFileRoot(projectDir);

function swapSessionRegistry(t, entries = {}) {
  const previous = globalThis.__piSessions;
  globalThis.__piSessions = new Map(Object.entries(entries));
  t.after(() => {
    globalThis.__piSessions = previous;
  });
  return globalThis.__piSessions;
}

function swapStartingManagers(t, entries = {}) {
  const previous = globalThis.__piStartingManagers;
  globalThis.__piStartingManagers = new Map(Object.entries(entries));
  t.after(() => {
    globalThis.__piStartingManagers = previous;
  });
  return globalThis.__piStartingManagers;
}

function createTempBashLog(t, content) {
  const filePath = path.resolve(os.tmpdir(), `pi-bash-${randomUUID()}.log`);
  fs.writeFileSync(filePath, content, "utf8");
  t.after(() => fs.rmSync(filePath, { force: true }));
  return filePath;
}

function createLiveTestWrapper(t, options = {}) {
  const sessionId = options.sessionId ?? randomUUID();
  const sessionManager = options.sessionManager ?? SessionManager.inMemory(projectDir);
  let listener = null;
  const pendingBashMessages = [];

  const inner = {
    sessionId,
    sessionFile: options.sessionFile,
    isStreaming: options.isStreaming ?? false,
    isCompacting: false,
    isBashRunning: false,
    get hasPendingBashMessages() {
      return pendingBashMessages.length > 0;
    },
    autoCompactionEnabled: false,
    autoRetryEnabled: false,
    model: { id: "m", provider: "p", contextWindow: 1000 },
    modelRuntime: {
      getModel: () => undefined,
      refresh: async () => undefined,
    },
    sessionManager,
    settingsManager: {
      getShellPath: () => undefined,
      getDefaultTools: () => [],
    },
    systemPrompt: "",
    agent: {
      toolExecution: "sequential",
      state: {
        streamingMessage: options.streamingMessage,
      },
      hasQueuedMessages: () => false,
    },
    extensionRunner: options.extensionRunner ?? {},
    promptTemplates: [],
    resourceLoader: {
      getSkills: () => ({ skills: [] }),
      getAgentsFiles: () => ({ agentsFiles: [] }),
    },
    subscribe(cb) {
      listener = cb;
      return () => {
        listener = null;
      };
    },
    emit(event) {
      listener?.(event);
    },
    recordBashResult(command, result, recordOptions) {
      const bashMessage = {
        role: "bashExecution",
        command,
        output: result.output,
        exitCode: result.exitCode,
        cancelled: result.cancelled,
        truncated: result.truncated,
        fullOutputPath: result.fullOutputPath,
        timestamp: Date.now(),
        excludeFromContext: recordOptions?.excludeFromContext,
      };
      if (inner.isStreaming) pendingBashMessages.push(bashMessage);
      else sessionManager.appendMessage(bashMessage);
    },
    async executeBash(command, _onChunk, execOptions) {
      const result = await options.onExecuteBash(command, execOptions);
      inner.recordBashResult(command, result, execOptions);
      return result;
    },
    flushPendingBash() {
      while (pendingBashMessages.length > 0) {
        sessionManager.appendMessage(pendingBashMessages.shift());
      }
    },
    abortBash() {},
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    clearQueue: () => ({ steering: [], followUp: [] }),
    getAllTools: () => [],
    getActiveToolNames: () => [],
    setActiveToolsByName() {},
    getContextUsage: () => ({ percent: 1, contextWindow: 1000, tokens: 10 }),
    dispose() {},
  };

  const wrapper = new AgentSessionWrapper(inner);
  wrapper.start();
  t.after(() => wrapper.destroy());
  return { sessionId, sessionManager, inner, wrapper };
}

function requestFile(filePath, { type = "read", sessionId } = {}) {
  const query = new URLSearchParams({ type });
  if (sessionId) query.set("sessionId", sessionId);
  return getFileRoute(new NextRequest(`http://localhost/api/files/x?${query.toString()}`), {
    params: Promise.resolve({ path: filePath.replace(/\\/g, "/").split("/").filter(Boolean) }),
  });
}

function requestBashOutput(sessionId, filePath, { download = false } = {}) {
  const query = new URLSearchParams({ path: filePath });
  if (download) query.set("download", "1");
  return getBashOutputRoute(new NextRequest(`http://localhost/api/agent/${sessionId}/bash-output?${query.toString()}`), {
    params: Promise.resolve({ id: sessionId }),
  });
}

test("beside-run `!` command fullOutputPath is authorized while streaming and cleared on settle/destroy", async (t) => {
  const fullOutputPath = createTempBashLog(t, "line 1\nline 2\nfull output\n");
  const hookedOutputPath = createTempBashLog(t, "hooked full output\n");
  const otherOutputPath = createTempBashLog(t, "other session output\n");
  const otherSessionId = randomUUID();

  let nextHookResult = null;
  const { sessionId, inner, wrapper } = createLiveTestWrapper(t, {
    isStreaming: true,
    extensionRunner: {
      emitUserBash: async () => (nextHookResult ? { result: nextHookResult } : undefined),
    },
    onExecuteBash: async () => ({
      output: "full output\n",
      exitCode: 0,
      cancelled: false,
      truncated: true,
      fullOutputPath,
    }),
  });
  swapSessionRegistry(t, { [sessionId]: wrapper });

  await wrapper.send({ type: "bash", command: "seq 5000" });

  // While the run is still streaming, pi defers the bashExecution entry from sessionManager.
  assert.equal(inner.sessionManager.getEntries().length, 0);
  assert.equal(await isBashOutputPathReferencedBySession(fullOutputPath, sessionId), true);

  const allowedRes = await requestBashOutput(sessionId, fullOutputPath);
  assert.equal(allowedRes.status, 200);
  assert.deepEqual(await allowedRes.json(), {
    success: true,
    data: { output: "line 1\nline 2\nfull output\n" },
  });

  const downloadRes = await requestBashOutput(sessionId, fullOutputPath, { download: true });
  assert.equal(downloadRes.status, 200);
  assert.equal(await downloadRes.text(), "line 1\nline 2\nfull output\n");

  // Unreferenced bash logs and other session ids remain 403 forbidden.
  assert.equal((await requestBashOutput(sessionId, otherOutputPath)).status, 403);
  assert.equal((await requestBashOutput(otherSessionId, fullOutputPath)).status, 403);

  // An extension's user_bash result recorded beside a run is authorized too.
  nextHookResult = {
    output: "hooked\n",
    exitCode: 0,
    cancelled: false,
    truncated: true,
    fullOutputPath: hookedOutputPath,
  };
  await wrapper.send({ type: "bash", command: "hooked-cmd" });
  assert.equal((await requestBashOutput(sessionId, hookedOutputPath)).status, 200);

  // When the run settles, pi flushes pending bash messages to sessionManager before agent_settled.
  inner.isStreaming = false;
  inner.flushPendingBash();
  inner.emit({ type: "agent_end", messages: [] });
  inner.emit({ type: "agent_settled", aborted: false });

  assert.equal(wrapper.hasPendingBashOutputPath(fullOutputPath), false);
  assert.equal(wrapper.hasPendingBashOutputPath(hookedOutputPath), false);
  // Still authorized via the flushed sessionManager entries in memory (still no file on disk).
  assert.equal((await requestBashOutput(sessionId, fullOutputPath)).status, 200);
  assert.equal((await requestBashOutput(sessionId, hookedOutputPath)).status, 200);

  // Destroying a wrapper while a bash message was still pending drops transient state cleanly.
  const transientPath = createTempBashLog(t, "transient\n");
  const transient = createLiveTestWrapper(t, {
    isStreaming: true,
    onExecuteBash: async () => ({
      output: "transient\n",
      exitCode: 0,
      truncated: true,
      fullOutputPath: transientPath,
    }),
  });
  globalThis.__piSessions.set(transient.sessionId, transient.wrapper);
  await transient.wrapper.send({ type: "bash", command: "seq 9999" });
  assert.equal(await isBashOutputPathReferencedBySession(transientPath, transient.sessionId), true);
  transient.wrapper.destroy();
  assert.equal(transient.wrapper.hasPendingBashOutputPath(transientPath), false);
  assert.equal(await isBashOutputPathReferencedBySession(transientPath, transient.sessionId), false);
});

test("first-turn unflushed and streaming external media paths are authorized while unreferenced outside paths stay 403", async (t) => {
  const chartPath = path.join(outsideRoot, "streaming-chart.png");
  const firstTurnDocPath = path.join(outsideRoot, "first-turn-notes.md");
  const secretPath = path.join(outsideRoot, "id_ed25519");
  fs.writeFileSync(chartPath, "PNGDATA");
  fs.writeFileSync(firstTurnDocPath, "# First turn notes\n");
  fs.writeFileSync(secretPath, "PRIVATE KEY");

  const { sessionId, inner, wrapper, sessionManager } = createLiveTestWrapper(t, {
    isStreaming: true,
    streamingMessage: {
      role: "assistant",
      content: [{ type: "text", text: `Here is the chart: ![chart](${chartPath})` }],
      model: "m",
      provider: "p",
    },
  });
  // First-turn user message + an untrusted MCP tool result in memory, with no .jsonl flushed to disk.
  sessionManager.appendMessage({
    role: "user",
    content: `Please review ${firstTurnDocPath}`,
    timestamp: 1,
  });
  sessionManager.appendMessage({
    role: "toolResult",
    toolCallId: "call-mcp",
    toolName: "mcp__files__list",
    content: [{ type: "text", text: `Found ${secretPath}` }],
    isError: false,
    timestamp: 2,
  });
  swapSessionRegistry(t, { [sessionId]: wrapper });

  assert.equal(await isFilePathReferencedBySession(chartPath, sessionId), true);
  assert.equal(await isFilePathReferencedBySession(firstTurnDocPath, sessionId), true);
  assert.equal(await isFilePathReferencedBySession(secretPath, sessionId), false);

  const metaRes = await requestFile(chartPath, { type: "meta", sessionId });
  assert.equal(metaRes.status, 200);

  const readChartRes = await requestFile(chartPath, { type: "read", sessionId });
  assert.equal(readChartRes.status, 200);
  assert.equal(await readChartRes.text(), "PNGDATA");

  const readDocRes = await requestFile(firstTurnDocPath, { type: "read", sessionId });
  assert.equal(readDocRes.status, 200);
  const readDocJson = await readDocRes.json();
  assert.equal(readDocJson.content, "# First turn notes\n");
  assert.deepEqual(readDocJson.edit, { editable: false, reason: "access" });

  // Unreferenced or untrusted-tool-mentioned outside files and requests without sessionId stay 403.
  assert.equal((await requestFile(secretPath, { type: "read", sessionId })).status, 403);
  assert.equal((await requestFile(chartPath, { type: "read" })).status, 403);

  // Once streaming ends and streamingMessage clears, an unpersisted path that never landed in entries is not kept.
  inner.agent.state.streamingMessage = undefined;
  assert.equal(await isFilePathReferencedBySession(chartPath, sessionId), false);
});

test("live and starting sessions avoid redundant on-disk JSONL re-parses unless an external process appended", async (t) => {
  const sessionDir = path.join(testRoot, "persisted-sessions");
  fs.mkdirSync(sessionDir, { recursive: true });
  const persistedSm = SessionManager.create(projectDir, sessionDir);
  const sessionId = persistedSm.getSessionId();
  const referencedPath = path.join(outsideRoot, "persisted-report.png");
  const unreferencedPath = path.join(outsideRoot, "never-mentioned.png");
  const cliAppendedPath = path.join(outsideRoot, "from-cli.png");
  const bashLogPath = createTempBashLog(t, "persisted bash\n");

  persistedSm.appendMessage({
    role: "user",
    content: `Inspect ${referencedPath}`,
    timestamp: 1,
  });
  persistedSm.appendMessage({
    role: "bashExecution",
    command: "seq 5000",
    output: "tail",
    truncated: true,
    fullOutputPath: bashLogPath,
    timestamp: 2,
  });
  const sessionFile = persistedSm.getSessionFile();
  assert.ok(sessionFile && fs.existsSync(sessionFile));
  cacheSessionPath(sessionId, sessionFile);
  invalidateSessionManagerCache(sessionFile);
  t.after(() => {
    invalidateSessionPathCache(sessionId);
    invalidateSessionManagerCache(sessionFile);
  });

  const { wrapper } = createLiveTestWrapper(t, {
    sessionId,
    sessionFile,
    sessionManager: persistedSm,
  });
  swapSessionRegistry(t, { [sessionId]: wrapper });

  const originalOpen = SessionManager.open.bind(SessionManager);
  let diskOpens = 0;
  t.mock.method(SessionManager, "open", (...args) => {
    diskOpens += 1;
    return originalOpen(...args);
  });

  // Both hits and misses on an up-to-date live session answer from memory without SessionManager.open().
  assert.equal(await isFilePathReferencedBySession(referencedPath, sessionId), true);
  assert.equal(await isFilePathReferencedBySession(unreferencedPath, sessionId), false);
  assert.equal(await isBashOutputPathReferencedBySession(bashLogPath, sessionId), true);
  assert.equal(await isBashOutputPathReferencedBySession("/tmp/pi-bash-missing.log", sessionId), false);
  assert.equal(diskOpens, 0);
  assert.equal(globalThis.__piSmCache?.size ?? 0, 0);

  // While a session is mid-startup (in __piStartingManagers, before __piSessions registration), it also avoids a second parse.
  globalThis.__piSessions.clear();
  swapStartingManagers(t, { [sessionId]: persistedSm });
  assert.equal(await isFilePathReferencedBySession(referencedPath, sessionId), true);
  assert.equal(await isFilePathReferencedBySession(unreferencedPath, sessionId), false);
  assert.equal(await isBashOutputPathReferencedBySession(bashLogPath, sessionId), true);
  assert.equal(diskOpens, 0);

  // If the pi CLI appends a new entry on disk while the live wrapper is still open, disk-ahead fallback authorizes it.
  globalThis.__piStartingManagers.clear();
  globalThis.__piSessions.set(sessionId, wrapper);
  const externalEntry = {
    type: "message",
    id: "cli-entry-99",
    parentId: persistedSm.getLeafId(),
    timestamp: "2026-01-01T00:01:00.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: `CLI wrote ${cliAppendedPath}` }],
      model: "m",
      provider: "p",
    },
  };
  fs.appendFileSync(sessionFile, `${JSON.stringify(externalEntry)}\n`, "utf8");

  assert.equal(await isFilePathReferencedBySession(cliAppendedPath, sessionId), true);
  assert.equal(diskOpens, 1);
});
