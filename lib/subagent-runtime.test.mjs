import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createSubagentController, getSessionIdsWithUnsettledSubagentRuns, hasUnsettledSubagentRun, subagentDebugSnapshot } = await jiti.import("./subagent-runtime.ts");
const { SUBAGENT_NOTIFICATION_PREFIX, subagentFinalText } = await jiti.import("./subagent-extension.ts");
/** The assistant message entry a fake run appends, which its result reads. */
const assistantReply = (text) => ({ type: "message", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } });

/** A fake SessionManager's name: the latest `session_info` entry, as pi's `getSessionName()`. */
function sessionNameOf(entries) {
  return [...entries].reverse().find((entry) => entry.type === "session_info")?.name;
}

function completedRun() {
  return {
    sessionId: "child-session",
    sessionPath: "/tmp/child.jsonl",
    parentSessionId: "parent-session",
    parentToolCallId: "tool-call",
    profile: "Explore",
    description: "Inspect parser",
    task: "Find the parser",
    runInBackground: true,
    status: "completed",
    createdAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:01:00.000Z",
    result: "Parser found",
  };
}

test("completion notification reopens an idle parent and uses its current session", async () => {
  const delivered = [];
  const reopened = [];
  let ready = false;
  let parent;
  const liveParent = {
    cwd: "/tmp",
    sessionFile: "/tmp/parent.jsonl",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => { ready = true; },
    inner: {
      sendCustomMessage: async (message, options) => delivered.push({ message, options }),
    },
  };
  const controller = createSubagentController({
    getSession: () => parent,
    registerSession: () => {},
    reopenSession: async (sessionId, sessionFile) => {
      reopened.push([sessionId, sessionFile]);
      parent = liveParent;
      return liveParent;
    },
    resolveSessionPath: async () => "/tmp/parent.jsonl",
    invalidateSessionList: () => {},
  });

  await controller.extensionRuntime.notifyParent(completedRun());

  assert.deepEqual(reopened, [["parent-session", "/tmp/parent.jsonl"]]);
  assert.equal(ready, true);
  assert.equal(delivered.length, 1);
  assert.equal(
    delivered[0].message.content,
    `${SUBAGENT_NOTIFICATION_PREFIX}Subagent child-session completed.\n\nParser found`,
  );
  // Compaction reads custom messages as user turns, so the report must announce that it is not one (#875).
  assert.match(delivered[0].message.content, /^The following is a background subagent's report/);
  assert.equal(delivered[0].message.details.sessionId, "child-session");
  assert.deepEqual(delivered[0].options, { deliverAs: "followUp", triggerTurn: true });
});

test("disabled built-in subagents reject stale Agent calls before starting", async () => {
  const controller = createSubagentController({
    getSession: () => { throw new Error("must not inspect a parent"); },
    registerSession: () => {},
    reopenSession: async () => { throw new Error("unused"); },
    resolveSessionPath: async () => null,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => false,
  });

  await assert.rejects(
    controller.extensionRuntime.start({
      parentContext: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } },
      parentToolCallId: "call",
      profile: "explore",
      task: "Inspect",
      description: "Inspect",
    }),
    /built-in sub-agents are disabled/,
  );
});

function makeDirectTurnChild(lastEntry) {
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "explore",
      description: "Inspect parser",
      task: "old task",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    lastEntry,
  ];
  const child = {
    inner: {
      sessionId: "child",
      sessionFile: "/tmp/child.jsonl",
      sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
      setSessionName: (name) => entries.push({ type: "session_info", name }),
      getLastAssistantText: () => "direct reply",
    },
    sessionFile: "/tmp/child.jsonl",
    cwd: tmpdir(),
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => {},
  };
  const reopened = [];
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : undefined,
    registerSession: () => {},
    reopenSession: async (id) => { reopened.push(id); return child; },
    resolveSessionPath: async () => "/tmp/child.jsonl",
    invalidateSessionList: () => {},
  });
  return { controller, entries, reopened };
}

test("a turn in the chat of a child a restart cut off settles its run and leaves the parent asleep", async () => {
  const running = { type: "custom", customType: "pi-web:subagent-status", data: { version: 1, status: "running" } };
  const { controller, entries, reopened } = makeDirectTurnChild(running);
  assert.equal((await controller.get("child"))?.status, "interrupted");

  controller.settleDirectTurn("child", false);
  const settled = await controller.get("child");
  assert.equal(settled?.status, "completed");
  assert.equal(settled?.result, "direct reply");
  assert.deepEqual(reopened, [], "the parent's model is not woken");

  // Settled now, so a later turn leaves its report alone.
  const count = entries.length;
  controller.settleDirectTurn("child", false);
  assert.equal(entries.length, count);
});

test("a stopped turn in a cut-off child's chat reads as aborted", async () => {
  const running = { type: "custom", customType: "pi-web:subagent-status", data: { version: 1, status: "running" } };
  const { controller } = makeDirectTurnChild(running);
  controller.settleDirectTurn("child", true);
  assert.equal((await controller.get("child"))?.status, "aborted");
});

test("talking to a finished child keeps its report", async () => {
  const finished = { type: "custom", customType: "pi-web:subagent-result", data: { version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "ORIGINAL REPORT" } };
  const { controller, entries } = makeDirectTurnChild(finished);
  const count = entries.length;
  controller.settleDirectTurn("child", false);
  assert.equal(entries.length, count);
  assert.equal((await controller.get("child"))?.result, "ORIGINAL REPORT");
});

test("resume reuses the persisted child session and keeps its session id", async () => {
  const calls = [];
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "explore",
      description: "old task",
      task: "old",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "custom", customType: "pi-web:subagent-result", data: {
      version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old result",
    } },
  ];
  const childInner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    prompt: async (task) => { calls.push(task); entries.push(assistantReply("new result")); },
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const execution = await controller.extensionRuntime.resume({
    parentContext: parent.inner,
    parentToolCallId: "new-call",
    sessionId: "child",
    task: "continue this",
    description: "Continue task",
  });
  const result = await execution.completion;
  assert.equal(execution.run.sessionId, "child");
  assert.equal(result.sessionId, "child");
  assert.equal(result.status, "completed");
  assert.deepEqual(calls, ["continue this"]);
  // The resumed run's notification must be distinguishable from the first run's (#985).
  assert.equal(result.resumed, true);
  assert.equal(execution.run.resumed, true);
  // A new description renames the child, as a spawn names it (#1735).
  assert.equal(sessionNameOf(entries), "Continue task");
  assert.equal(result.description, "Continue task");
});

test("two parallel resumes of one child run it once and refuse the other", async () => {
  // The Agent tool runs in parallel: both calls read the child settled before either stored its run.
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1, parentSessionId: "parent", parentSessionPath: "/tmp/parent.jsonl", parentToolCallId: "old-call",
      profile: "explore", description: "old task", task: "old", runInBackground: false, createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "custom", customType: "pi-web:subagent-result", data: { version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old" } },
  ];
  const prompts = [];
  let running = false;
  const inner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    prompt: async (task) => {
      running = true;
      prompts.push(task);
      await new Promise((resolve) => setTimeout(resolve, 10));
      entries.push(assistantReply(`done ${task}`));
      running = false;
    },
    abort: async () => {},
  };
  const child = { inner, sessionFile: inner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => running, waitUntilReady: async () => {} };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const resume = (task) => controller.extensionRuntime.resume({
    parentContext: parent.inner, parentToolCallId: `call-${task}`, sessionId: "child", task, description: "",
  });

  const [first, second] = await Promise.allSettled([resume("a"), resume("b")]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "rejected", "the second resume must not start a run of its own");
  assert.match(second.reason.message, /already running/);
  const finished = await first.value.completion;
  assert.equal(finished.result, "done a");
  assert.deepEqual(prompts, ["a"]);
});

test("a Read-only parent refuses to resume a child whose tools can write", async () => {
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1, parentSessionId: "parent", parentSessionPath: "/tmp/parent.jsonl", parentToolCallId: "old-call",
      profile: "general-purpose", description: "old task", task: "old", runInBackground: false, createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "custom", customType: "pi-web:subagent-result", data: { version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old" } },
  ];
  const prompts = [];
  let activeTools = ["read", "bash", "edit", "write"];
  const inner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    getActiveToolNames: () => activeTools,
    prompt: async (task) => { prompts.push(task); entries.push(assistantReply("done")); },
    abort: async () => {},
  };
  const child = { inner, sessionFile: inner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const pin = { type: "custom", customType: "pi-web:tool-selection", data: { version: 1, tools: ["read", "grep", "find", "ls"] } };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [pin] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const resume = () => controller.extensionRuntime.resume({
    parentContext: parent.inner, parentToolCallId: "new-call", sessionId: "child", task: "continue", description: "",
  });

  await assert.rejects(resume(), /read-only tool selection.*"general-purpose".*\(bash, edit, write\)/);
  assert.deepEqual(prompts, []);
  // A child whose tools only read resumes as before.
  activeTools = ["read", "grep"];
  const finished = await (await resume()).completion;
  assert.equal(finished.status, "completed");
  assert.deepEqual(prompts, ["continue"]);
});

test("a resumed run reports its states and refreshes the session list as a started one does", async () => {
  // `start` and `resume` share one run path; resume used to skip the list refresh when its
  // run started, and the update and refresh when a parent's abort ended it before it started.
  const resumable = () => {
    const entries = [
      { type: "custom", customType: "pi-web:subagent", data: {
        version: 1, parentSessionId: "parent", parentSessionPath: "/tmp/parent.jsonl", parentToolCallId: "old-call",
        profile: "explore", description: "old task", task: "old", runInBackground: false, createdAt: "2026-01-01T00:00:00.000Z",
        resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
      } },
      { type: "custom", customType: "pi-web:subagent-result", data: { version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old" } },
    ];
    const prompts = [];
    const inner = {
      sessionId: "child",
      sessionFile: "/tmp/child.jsonl",
      sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
      setSessionName: (name) => entries.push({ type: "session_info", name }),
      prompt: async (task) => { prompts.push(task); entries.push(assistantReply("done")); },
      abort: async () => {},
    };
    const child = { inner, sessionFile: inner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
    const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
    const refreshes = [];
    const updates = [];
    const controller = createSubagentController({
      getSession: (id) => id === "child" ? child : parent,
      registerSession: () => {},
      reopenSession: async () => child,
      resolveSessionPath: async () => child.sessionFile,
      // Each refresh notes the run's status at that moment.
      invalidateSessionList: () => refreshes.push(updates.at(-1)),
      isBuiltInSubagentsEnabled: () => true,
    });
    const resume = (signal) => controller.extensionRuntime.resume({
      parentContext: parent.inner, parentToolCallId: "new-call", sessionId: "child", task: "again", description: "",
      signal, onUpdate: (run) => updates.push(run.status),
    });
    return { resume, updates, refreshes, prompts };
  };

  const ran = resumable();
  const finished = await (await ran.resume()).completion;
  assert.equal(finished.status, "completed");
  assert.deepEqual(ran.prompts, ["again"]);
  assert.ok(ran.updates.includes("running"));
  assert.ok(ran.refreshes.includes("running"), `refreshes: ${ran.refreshes}`);
  assert.equal(ran.refreshes.at(-1), "completed");

  const stopped = resumable();
  const controllerAbort = new AbortController();
  controllerAbort.abort();
  const aborted = await (await stopped.resume(controllerAbort.signal)).completion;
  assert.equal(aborted.status, "aborted");
  assert.deepEqual(stopped.prompts, [], "a run its parent stopped never prompts");
  assert.equal(stopped.updates.at(-1), "aborted");
  assert.equal(stopped.refreshes.at(-1), "aborted");
});

test("resume keeps the child's name when the call repeats it or leaves the description empty (#1735)", async () => {
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "explore",
      description: "old task",
      task: "old",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "session_info", name: "old task" },
    { type: "custom", customType: "pi-web:subagent-result", data: {
      version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old result",
    } },
  ];
  const childInner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    prompt: async () => { entries.push(assistantReply("new result")); },
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  for (const description of ["old task", "  "]) {
    const execution = await controller.extensionRuntime.resume({
      parentContext: parent.inner,
      parentToolCallId: "new-call",
      sessionId: "child",
      task: "continue",
      description,
    });
    await execution.completion;
  }
  assert.equal(entries.filter((entry) => entry.type === "session_info").length, 1);
});

test("a run's result reads its own messages as pi projects them, also when its prompt throws (#1726)", async () => {
  const message = (id, content, stopReason = "stop") => ({ type: "message", id, message: { role: "assistant", content, stopReason } });
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1, parentSessionId: "parent", parentSessionPath: "/tmp/parent.jsonl", parentToolCallId: "old-call",
      profile: "explore", description: "old task", task: "old", runInBackground: false, createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    message("old", [{ type: "text", text: "EARLIER_RUN_REPORT" }]),
    { type: "custom", customType: "pi-web:subagent-result", data: {
      version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "EARLIER_RUN_REPORT",
    } },
  ];
  const childInner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    prompt: async () => {
      entries.push(message("draft", [{ type: "text", text: "ORIGINAL_DRAFT" }]));
      entries.push({ type: "context_edit", id: "edit-1", targetId: "draft", replacement: { content: [{ type: "text", text: "FIRST_REWRITE" }] } });
      entries.push({ type: "context_edit", id: "edit-2", targetId: "draft", replacement: { content: "REWRITTEN_REPORT" } });
      entries.push(message("omitted", [{ type: "text", text: "OMITTED_ATTEMPT" }], "length"));
      entries.push({ type: "context_edit", id: "edit-3", targetId: "omitted", replacement: null });
      entries.push(message("step", [{ type: "text", text: "PARTIAL_STEP" }, { type: "toolCall", id: "call", name: "read", arguments: {} }], "toolUse"));
      throw new Error("FIXTURE_THROW");
    },
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const execution = await controller.extensionRuntime.resume({
    parentContext: parent.inner, parentToolCallId: "new-call", sessionId: "child", task: "continue", description: "Continue",
  });
  const result = await execution.completion;
  assert.equal(result.status, "failed");
  assert.equal(result.error, "FIXTURE_THROW");
  assert.equal(result.result, "REWRITTEN_REPORT\n\nPARTIAL_STEP");
});

for (const [label, live] of [["a live child", true], ["a reopened child", false]]) {
  test(`resume refuses ${label} whose worktree is gone, as a prompt sent to it does (#1202)`, async (t) => {
    // An isolated child's worktree is removed when its run ends.
    const worktree = await mkdtemp(join(tmpdir(), "pi-web-removed-worktree-"));
    await rm(worktree, { recursive: true });
    const calls = [];
    const entries = [
      { type: "custom", customType: "pi-web:subagent", data: {
        version: 1,
        parentSessionId: "parent",
        parentSessionPath: "/tmp/parent.jsonl",
        parentToolCallId: "old-call",
        profile: "general-purpose",
        description: "old task",
        task: "old",
        runInBackground: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
        worktreePath: worktree,
        worktreeBranch: "pi-web-agent-test",
      } },
      { type: "custom", customType: "pi-web:subagent-result", data: {
        version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old result",
      } },
    ];
    // A released child is read back from its session file, and reopened from it.
    const sessions = await mkdtemp(join(tmpdir(), "pi-web-removed-worktree-sessions-"));
    t.after(() => rm(sessions, { recursive: true, force: true }));
    const sessionFile = join(sessions, "child.jsonl");
    await writeFile(sessionFile, [
      { type: "session", version: 3, id: "child", timestamp: "2026-01-01T00:00:00.000Z", cwd: worktree },
      ...entries.map((entry, index) => ({ ...entry, id: `e${index}`, parentId: index ? `e${index - 1}` : null, timestamp: "2026-01-01T00:00:00.000Z" })),
    ].map((line) => JSON.stringify(line)).join("\n") + "\n");
    const childInner = {
      sessionId: "child",
      sessionFile,
      sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
      setSessionName: (name) => entries.push({ type: "session_info", name }),
      prompt: async (task) => { calls.push(task); entries.push(assistantReply("new result")); },
      abort: async () => {},
    };
    const child = { inner: childInner, sessionFile, cwd: worktree, isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
    const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
    let reopened = 0;
    const controller = createSubagentController({
      getSession: (id) => id === "child" ? (live ? child : undefined) : parent,
      registerSession: () => {},
      reopenSession: async () => { reopened += 1; return child; },
      resolveSessionPath: async () => child.sessionFile,
      invalidateSessionList: () => {},
      isBuiltInSubagentsEnabled: () => true,
    });
    await assert.rejects(controller.extensionRuntime.resume({
      parentContext: parent.inner,
      parentToolCallId: "new-call",
      sessionId: "child",
      task: "continue this",
      description: "Continue task",
    }), { message: `Directory does not exist: ${worktree}. Start a new subagent instead.` });
    assert.equal(reopened, live ? 0 : 1);
    assert.deepEqual(calls, []);
    // Nothing was queued or recorded: the child still reads as its earlier, completed run.
    assert.equal(entries.length, 2);
    assert.equal((await controller.extensionRuntime.get("child")).status, "completed");
  });
}

/** A live isolated child whose session ends with `lifecycle`, resumed with `prompt` as its run. */
function resumeIsolatedChild(worktree, lifecycle, prompt = async () => {}) {
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "general-purpose",
      description: "old task",
      task: "old",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
      worktreePath: worktree,
      worktreeBranch: "pi-web-agent-test",
    } },
    lifecycle,
  ];
  const childInner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    prompt: async (...args) => { await prompt(...args); entries.push(assistantReply("new result")); },
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: worktree, isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  return {
    entries,
    before: () => controller.extensionRuntime.get("child"),
    resume: async () => (await controller.extensionRuntime.resume({
      parentContext: parent.inner,
      parentToolCallId: "new-call",
      sessionId: "child",
      task: "continue this",
      description: "Continue task",
    })).completion,
  };
}

/** The child as `get()` reads it from its session file once its wrapper is gone. */
async function readBackFromFile(t, cwd, entries) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-read-back-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessionFile = join(dir, "child.jsonl");
  await writeFile(sessionFile, [
    { type: "session", version: 3, id: "child", timestamp: "2026-01-01T00:00:00.000Z", cwd },
    ...entries.map((entry, index) => ({ ...entry, id: `e${index}`, parentId: index ? `e${index - 1}` : null, timestamp: "2026-01-01T00:00:00.000Z" })),
  ].map((line) => JSON.stringify(line)).join("\n") + "\n");
  return createSubagentController({
    getSession: () => undefined,
    registerSession: () => {},
    reopenSession: async () => { throw new Error("unused"); },
    resolveSessionPath: async () => sessionFile,
    invalidateSessionList: () => {},
  }).extensionRuntime.get("child");
}

test("a resumed isolated child is told its worktree is still there, never that it was removed (#1202)", async (t) => {
  const worktree = await mkdtemp(join(tmpdir(), "pi-web-kept-worktree-"));
  t.after(() => rm(worktree, { recursive: true, force: true }));
  const earlier = [
    // The process stopped mid-run: nothing removed the worktree, and no result was recorded.
    ["an interrupted run", "interrupted", { type: "custom", customType: "pi-web:subagent-status", data: { version: 1, status: "running" } }],
    // The earlier run's removal was refused; that refusal's reason is not this run's.
    ["a run that kept it", "completed", { type: "custom", customType: "pi-web:subagent-result", data: {
      version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old result", worktreeExists: true,
      worktreeCleanupError: `Worktree retained at ${worktree}: fatal: '${worktree}' contains modified or untracked files, use --force to delete it`,
    } }],
  ];
  for (const [label, status, lifecycle] of earlier) {
    await t.test(`after ${label}`, async (t) => {
      const child = resumeIsolatedChild(worktree, lifecycle);
      assert.equal((await child.before()).status, status);
      const result = await child.resume();
      const text = subagentFinalText(result);
      assert.equal(text, `Subagent child completed.\n\nIts worktree is still at ${worktree} (branch pi-web-agent-test).\n\nnew result`);
      assert.deepEqual(child.entries.at(-1).data, { version: 1, status: "completed", completedAt: result.completedAt, result: "new result", worktreeExists: true });
      assert.equal(subagentFinalText(await readBackFromFile(t, worktree, child.entries)), text);
    });
  }
});

test("a worktree removed during a resumed run is reported removed, live and read back (#1202)", async (t) => {
  const worktree = await mkdtemp(join(tmpdir(), "pi-web-removed-during-run-"));
  t.after(() => rm(worktree, { recursive: true, force: true }));
  const child = resumeIsolatedChild(worktree, { type: "custom", customType: "pi-web:subagent-result", data: {
    version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old result", worktreeExists: true,
  } }, () => rm(worktree, { recursive: true }));
  const result = await child.resume();
  const text = subagentFinalText(result);
  assert.equal(text, "Subagent child completed.\n\nIts worktree was removed; branch pi-web-agent-test keeps any commits it made.\n\nnew result");
  assert.equal(child.entries.at(-1).data.worktreeExists, false);
  assert.equal(subagentFinalText(await readBackFromFile(t, worktree, child.entries)), text);
});

test("a run collected and resumed in the same turn keeps its held notification suppressed", async () => {
  const delivered = [];
  let parentRunning = true;
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "explore",
      description: "old task",
      task: "old",
      runInBackground: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "custom", customType: "pi-web:subagent-result", data: {
      version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "old result",
    } },
  ];
  let finishResumed;
  const childInner = {
    sessionId: "collect-and-resume-child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    prompt: () => new Promise((resolve) => { finishResumed = () => { entries.push(assistantReply("new result")); resolve(); }; }),
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = {
    inner: {
      sessionManager: { getSessionId: () => "parent", getEntries: () => [] },
      sendCustomMessage: async (message, options) => delivered.push({ message, options }),
      // A run with no turn boundary yet: the notification waits for the parent to go idle.
      subscribe: () => () => {},
      agent: { hasQueuedMessages: () => false },
    },
    sessionFile: "/tmp/parent.jsonl",
    cwd: "/tmp",
    isAlive: () => true,
    isRunning: () => parentRunning,
    waitUntilReady: async () => {},
  };
  const controller = createSubagentController({
    getSession: (id) => id === "collect-and-resume-child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const first = await controller.extensionRuntime.get("collect-and-resume-child");

  // Run 1's notification is held while the parent turn runs; in that turn the parent
  // collects run 1 with get_subagent_result and immediately resumes the same child.
  const heldFirst = controller.extensionRuntime.notifyParent(first);
  await new Promise((resolve) => setTimeout(resolve, 250));
  controller.extensionRuntime.markResultConsumed(first);
  const execution = await controller.extensionRuntime.resume({
    parentContext: parent.inner,
    parentToolCallId: "new-call",
    sessionId: "collect-and-resume-child",
    task: "continue this",
    description: "Continue task",
  });
  parentRunning = false;
  await heldFirst;
  assert.equal(delivered.length, 0, "run 1 was already collected; delivering it again is the #889 duplicate");

  // The resumed run finishes later and is notified: the earlier mark names run 1, not this run.
  finishResumed();
  const second = await execution.completion;
  assert.notEqual(second.completedAt, first.completedAt);
  await controller.extensionRuntime.notifyParent(second);
  assert.equal(delivered.length, 1);
});

test("a resumed run that fails right away still notifies after the parent inspected the earlier failure (#987)", async () => {
  const delivered = [];
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "explore",
      description: "old task",
      task: "old",
      runInBackground: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "message", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "stream disconnected" } },
    { type: "custom", customType: "pi-web:subagent-result", data: {
      version: 1, status: "failed", completedAt: "2026-01-01T00:01:00.000Z", error: "stream disconnected",
    } },
  ];
  const childInner = {
    sessionId: "failed-resume-child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    // The resumed run is rejected by the provider at once; pi records that as an errored assistant message.
    prompt: async () => {
      entries.push({ type: "message", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "400 Bad Request" } });
    },
    getLastAssistantText: () => undefined,
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = {
    inner: {
      sessionManager: { getSessionId: () => "parent", getEntries: () => [] },
      sendCustomMessage: async (message, options) => delivered.push({ message, options }),
    },
    sessionFile: "/tmp/parent.jsonl",
    cwd: "/tmp",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => {},
  };
  const controller = createSubagentController({
    getSession: (id) => id === "failed-resume-child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });

  // Run 1's failure is delivered, then the parent inspects it with get_subagent_result before retrying.
  const first = await controller.extensionRuntime.get("failed-resume-child");
  await controller.extensionRuntime.notifyParent(first);
  controller.extensionRuntime.markResultConsumed(first);

  const execution = await controller.extensionRuntime.resume({
    parentContext: parent.inner,
    parentToolCallId: "retry-call",
    sessionId: "failed-resume-child",
    task: "retry with the fix",
    description: "Retry",
  });
  const second = await execution.completion;
  assert.equal(second.status, "failed");
  await controller.extensionRuntime.notifyParent(second);

  assert.equal(delivered.length, 2, "the retry's failure must reach the parent, or it waits forever");
  assert.match(delivered[1].message.content, /Subagent failed-resume-child failed: 400 Bad Request/);
  assert.deepEqual(delivered[1].options, { deliverAs: "followUp", triggerTurn: true });
});

test("resume rejects a child owned by another parent", async () => {
  const controller = createSubagentController({
    getSession: (id) => id === "parent" ? { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} } : undefined,
    registerSession: () => {},
    reopenSession: async () => { throw new Error("unused"); },
    resolveSessionPath: async () => null,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  await assert.rejects(controller.extensionRuntime.resume({
    parentContext: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } },
    parentToolCallId: "call",
    sessionId: "missing",
    task: "continue",
    description: "Continue",
  }), /Subagent not found/);
});

test("a run whose last assistant message ended with a provider error is reported as failed, not completed", async () => {
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "builder",
      description: "old task",
      task: "old",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "custom", customType: "pi-web:subagent-result", data: { version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z" } },
  ];
  const childInner = {
    sessionId: "child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: { getEntries: () => entries, appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }), getSessionName: () => sessionNameOf(entries) },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    // pi's agent loop records a provider stream error as an assistant message and resolves prompt() normally.
    prompt: async () => {
      entries.push({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "edit", arguments: {} }], stopReason: "error", errorMessage: "stream error: stream disconnected before completion" } });
    },
    getLastAssistantText: () => undefined,
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = { inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } }, sessionFile: "/tmp/parent.jsonl", cwd: "/tmp", isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const controller = createSubagentController({
    getSession: (id) => id === "child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const execution = await controller.extensionRuntime.resume({
    parentContext: parent.inner,
    parentToolCallId: "new-call",
    sessionId: "child",
    task: "continue this",
    description: "Continue task",
  });
  const result = await execution.completion;
  assert.equal(result.status, "failed");
  assert.match(result.error, /stream disconnected/);
  const persisted = entries.at(-1);
  assert.equal(persisted.customType, "pi-web:subagent-result");
  assert.equal(persisted.data.status, "failed");
  assert.match(persisted.data.error, /stream disconnected/);
});

function orphanedEntries(status) {
  return [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "call",
      profile: "explore",
      description: "Find parser",
      task: "Find the parser",
      runInBackground: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    } },
    { type: "custom", customType: "pi-web:subagent-status", data: { version: 1, status } },
  ];
}

function orphanController(child) {
  return createSubagentController({
    getSession: () => child,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => undefined,
    invalidateSessionList: () => {},
  });
}

test("a live child left with a running status but no active run reads as interrupted", async () => {
  for (const status of ["running", "queued"]) {
    const entries = orphanedEntries(status);
    const child = {
      inner: { sessionManager: { getEntries: () => entries } },
      sessionFile: "/tmp/child.jsonl",
      isAlive: () => true,
      isRunning: () => false,
    };

    const run = await orphanController(child).extensionRuntime.get("orphan-child");

    assert.equal(run.status, "interrupted", `persisted ${status} without a result`);
  }
});

test("a child whose wrapper is still running keeps reporting running", async () => {
  const entries = orphanedEntries("running");
  const child = {
    inner: { sessionManager: { getEntries: () => entries } },
    sessionFile: "/tmp/child.jsonl",
    isAlive: () => true,
    isRunning: () => true,
  };

  const run = await orphanController(child).extensionRuntime.get("orphan-child");

  assert.equal(run.status, "running");
});

test("a child session read back from disk after a restart mid-run reads as interrupted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-orphaned-subagent-"));
  try {
    const sessionPath = join(dir, "child.jsonl");
    const header = { type: "session", version: 3, id: "orphan-child", timestamp: "2026-01-01T00:00:00.000Z", cwd: dir, parentSession: "/tmp/parent.jsonl" };
    const lines = [header, ...orphanedEntries("running").map((entry, index) => ({
      ...entry,
      id: `e${index}`,
      parentId: index === 0 ? null : `e${index - 1}`,
      timestamp: "2026-01-01T00:00:00.000Z",
    }))];
    await writeFile(sessionPath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    const controller = createSubagentController({
      getSession: () => undefined,
      registerSession: () => {},
      reopenSession: async () => { throw new Error("unused"); },
      resolveSessionPath: async () => sessionPath,
      invalidateSessionList: () => {},
    });

    const run = await controller.extensionRuntime.get("orphan-child");

    assert.equal(run.status, "interrupted");
    assert.equal(run.completedAt, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function idleParentDependencies(delivered, overrides = {}) {
  const parent = {
    cwd: "/tmp",
    sessionFile: "/tmp/parent.jsonl",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => {},
    inner: {
      sendCustomMessage: async (message, options) => delivered.push({ message, options }),
      // A busy parent here never reaches a turn boundary, so a held notification waits for idle.
      subscribe: () => () => {},
      agent: { hasQueuedMessages: () => false },
    },
    ...overrides,
  };
  return {
    getSession: () => parent,
    registerSession: () => {},
    reopenSession: async () => parent,
    resolveSessionPath: async () => "/tmp/parent.jsonl",
    invalidateSessionList: () => {},
  };
}

test("a result already collected with get_subagent_result is never delivered again", async () => {
  const delivered = [];
  const controller = createSubagentController(idleParentDependencies(delivered));
  const run = { ...completedRun(), sessionId: "collected-child" };

  controller.extensionRuntime.markResultConsumed(run);
  await controller.extensionRuntime.notifyParent(run);

  assert.equal(delivered.length, 0);

  // The mark is consumed, so a later run reusing that session ID still notifies.
  await controller.extensionRuntime.notifyParent({ ...run, completedAt: "2026-01-01T00:05:00.000Z" });
  assert.equal(delivered.length, 1);
});

test("a mark left by an earlier run never swallows the next run's notification (#987)", async () => {
  const delivered = [];
  const controller = createSubagentController(idleParentDependencies(delivered));
  const first = { ...completedRun(), sessionId: "rerun-child" };

  // Run 1 notifies first; the parent then polls get_subagent_result and marks a result
  // whose notification has already been delivered, so no notifyParent ever takes that mark.
  await controller.extensionRuntime.notifyParent(first);
  controller.extensionRuntime.markResultConsumed(first);
  assert.equal(delivered.length, 1);

  const second = { ...first, parentToolCallId: "second-call", completedAt: "2026-01-01T00:05:00.000Z" };
  await controller.extensionRuntime.notifyParent(second);

  assert.equal(delivered.length, 2);
  assert.equal(delivered[1].options.triggerTurn, true);
});

test("a notification waits for a busy parent and is dropped when that turn collects the result", async () => {
  const delivered = [];
  let running = true;
  const controller = createSubagentController(idleParentDependencies(delivered, { isRunning: () => running }));
  const run = { ...completedRun(), sessionId: "racing-child" };

  const notified = controller.extensionRuntime.notifyParent(run);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(delivered.length, 0, "must not deliver while the parent turn is still running");

  // The parent's in-flight get_subagent_result call returns the same result, then the turn ends.
  controller.extensionRuntime.markResultConsumed(run);
  running = false;
  await notified;

  assert.equal(delivered.length, 0);
});

test("a notification held for a busy parent is delivered once that parent goes idle", async () => {
  const delivered = [];
  let running = true;
  const controller = createSubagentController(idleParentDependencies(delivered, { isRunning: () => running }));
  const run = { ...completedRun(), sessionId: "waiting-child" };

  const notified = controller.extensionRuntime.notifyParent(run);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(delivered.length, 0);

  running = false;
  await notified;

  assert.equal(delivered.length, 1);
  assert.equal(
    delivered[0].message.content,
    `${SUBAGENT_NOTIFICATION_PREFIX}Subagent waiting-child completed.\n\nParser found`,
  );
  assert.deepEqual(delivered[0].options, { deliverAs: "followUp", triggerTurn: true });
});

test("a session has an unsettled subagent run while one under it, at any depth, is in the run map", () => {
  const previous = globalThis.__piSubagentRuns;
  const stored = (sessionId, parentSessionId) => [sessionId, { run: { sessionId, parentSessionId } }];
  try {
    // parent -> child (idle, settled) -> grandchild (still running): the grandchild's end
    // starts a turn in the child, whose end starts one in the parent.
    globalThis.__piSubagentRuns = new Map([stored("grandchild", "child"), stored("other-child", "other")]);
    assert.equal(hasUnsettledSubagentRun("child"), true);
    assert.equal(hasUnsettledSubagentRun("parent"), false);
    globalThis.__piSubagentRuns.set(...stored("child", "parent"));
    assert.equal(hasUnsettledSubagentRun("parent"), true);
    assert.equal(hasUnsettledSubagentRun("grandchild"), false);
    assert.equal(hasUnsettledSubagentRun("unrelated"), false);
  } finally {
    globalThis.__piSubagentRuns = previous;
  }
});

test("a background run counts as unsettled until its parent notification is delivered", async () => {
  const ready = Promise.withResolvers();
  const delivered = [];
  const parent = {
    cwd: "/tmp",
    sessionFile: "/tmp/parent.jsonl",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: () => ready.promise,
    inner: { sendCustomMessage: async (message) => delivered.push(message) },
  };
  const controller = createSubagentController({
    getSession: () => parent,
    registerSession: () => {},
    reopenSession: async () => parent,
    resolveSessionPath: async () => "/tmp/parent.jsonl",
    invalidateSessionList: () => {},
  });
  // The run has left the run map; the parent's turn has not started yet.
  const notifying = controller.extensionRuntime.notifyParent(completedRun());
  assert.equal(hasUnsettledSubagentRun("parent-session"), true);
  ready.resolve();
  await notifying;
  assert.equal(delivered.length, 1);
  assert.equal(hasUnsettledSubagentRun("parent-session"), false);

  // A failed delivery lets go as well.
  parent.waitUntilReady = async () => { throw new Error("gone"); };
  await assert.rejects(controller.extensionRuntime.notifyParent(completedRun()), /gone/);
  assert.equal(hasUnsettledSubagentRun("parent-session"), false);
});

test("a parent notification stops counting once the turn it triggers has started (#1434)", async () => {
  const turn = Promise.withResolvers();
  let running = false;
  let unsettledInTurn;
  const parent = {
    cwd: "/tmp",
    sessionFile: "/tmp/parent.jsonl",
    isAlive: () => true,
    isRunning: () => running,
    waitUntilReady: async () => {},
    inner: {
      // pi marks the run active before its first await and resolves once that run settled.
      sendCustomMessage: (_message, options) => {
        assert.equal(options.triggerTurn, true);
        running = true;
        return turn.promise;
      },
    },
  };
  const controller = createSubagentController({
    getSession: () => parent,
    registerSession: () => {},
    reopenSession: async () => parent,
    resolveSessionPath: async () => "/tmp/parent.jsonl",
    invalidateSessionList: () => {},
  });

  const notifying = controller.extensionRuntime.notifyParent(completedRun());
  assert.deepEqual(getSessionIdsWithUnsettledSubagentRuns(), ["parent-session"]);
  await new Promise((resolve) => setImmediate(resolve));
  // The parent's run is under way: its own end decides the completion, so the report is no longer pending there.
  unsettledInTurn = hasUnsettledSubagentRun("parent-session");
  running = false;
  turn.resolve();
  await notifying;
  assert.equal(unsettledInTurn, false);
  assert.deepEqual(getSessionIdsWithUnsettledSubagentRuns(), []);
});

test("a result the parent collected no longer counts while its notification waits to be dropped", async () => {
  let running = true;
  const delivered = [];
  const parent = {
    cwd: "/tmp",
    sessionFile: "/tmp/parent.jsonl",
    isAlive: () => true,
    isRunning: () => running,
    waitUntilReady: async () => {},
    inner: {
      sendCustomMessage: async (message) => delivered.push(message),
      subscribe: () => () => {},
      agent: { hasQueuedMessages: () => false },
    },
  };
  const controller = createSubagentController({
    getSession: () => parent,
    registerSession: () => {},
    reopenSession: async () => parent,
    resolveSessionPath: async () => "/tmp/parent.jsonl",
    invalidateSessionList: () => {},
  });
  const run = completedRun();
  const notifying = controller.extensionRuntime.notifyParent(run);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(hasUnsettledSubagentRun("parent-session"), true);

  // get_subagent_result collects it inside the parent's run, which then ends with no report to wait for.
  controller.extensionRuntime.markResultConsumed(run);
  assert.equal(hasUnsettledSubagentRun("parent-session"), false);
  running = false;
  await notifying;
  assert.equal(delivered.length, 0);
});

test("a run whose status write throws leaves the run map, so its parent is not held forever (#1434)", async () => {
  let failOn = "running";
  let prompted = false;
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: {
      version: 1,
      parentSessionId: "parent",
      parentSessionPath: "/tmp/parent.jsonl",
      parentToolCallId: "old-call",
      profile: "explore",
      description: "old task",
      task: "old",
      runInBackground: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
    } },
    { type: "custom", customType: "pi-web:subagent-result", data: { version: 1, status: "completed", completedAt: "2026-01-01T00:01:00.000Z" } },
  ];
  const childInner = {
    sessionId: "unwritable-child",
    sessionFile: "/tmp/child.jsonl",
    sessionManager: {
      getEntries: () => entries,
      // The session file cannot be appended to (a full disk, its folder removed).
      appendCustomEntry: (type, data) => {
        if (data?.status === failOn) throw new Error("ENOSPC: no space left on device");
        entries.push({ type: "custom", customType: type, data });
      },
      getSessionName: () => sessionNameOf(entries),
    },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    prompt: async () => { prompted = true; },
    getLastAssistantText: () => undefined,
    abort: async () => {},
  };
  const child = { inner: childInner, sessionFile: childInner.sessionFile, cwd: tmpdir(), isAlive: () => true, isRunning: () => false, waitUntilReady: async () => {} };
  const parent = {
    inner: { sessionManager: { getSessionId: () => "parent", getEntries: () => [] } },
    sessionFile: "/tmp/parent.jsonl",
    cwd: "/tmp",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => {},
  };
  const controller = createSubagentController({
    getSession: (id) => id === "unwritable-child" ? child : parent,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });
  const resumeRequest = {
    parentContext: parent.inner,
    parentToolCallId: "retry-call",
    sessionId: "unwritable-child",
    task: "try again",
    description: "Retry",
    runInBackground: true,
  };

  const execution = await controller.extensionRuntime.resume(resumeRequest);
  const run = await execution.completion;
  assert.equal(run.status, "failed");
  assert.match(run.error, /ENOSPC/);
  assert.equal(prompted, false);
  assert.equal(hasUnsettledSubagentRun("parent"), false);

  // The same when the write that fails is the queued status, before the run is enqueued.
  failOn = "queued";
  await assert.rejects(controller.extensionRuntime.resume(resumeRequest), /ENOSPC/);
  assert.equal(hasUnsettledSubagentRun("parent"), false);
});

test("the debug snapshot lists a session's family at any depth with states and times only, and changes nothing", () => {
  const previousRuns = globalThis.__piSubagentRuns;
  const previousNotifications = globalThis.__piSubagentParentNotifications;
  const calls = [];
  const mcpWait = new AbortController();
  const stored = (sessionId, parentSessionId, extra = {}) => [sessionId, {
    run: {
      ...completedRun(),
      sessionId,
      parentSessionId,
      sessionPath: `/secret/path/${sessionId}.jsonl`,
      task: "secret task text",
      result: "secret result text",
      error: "secret provider error",
      worktreePath: "/secret/worktree",
      worktreeBranch: "secret-branch",
      status: "running",
    },
    completion: new Promise(() => {}),
    abortRequested: false,
    cancelQueued: () => { calls.push(`cancel ${sessionId}`); return true; },
    ...extra,
  }];
  try {
    globalThis.__piSubagentRuns = new Map([
      stored("grandchild", "child", { dispatchedAt: 2_000, mcpWait }),
      stored("other-child", "other"),
      stored("child", "parent", { dispatchedAt: 1_000, abortRequested: true }),
    ]);
    // One delivery added before a hot reload carries no `since`.
    globalThis.__piSubagentParentNotifications = new Set([
      { sessionId: "done-child", parentSessionId: "child", since: 3_000 },
      { sessionId: "old-child", parentSessionId: "parent" },
      { sessionId: "elsewhere", parentSessionId: "other" },
    ]);
    const keys = [...globalThis.__piSubagentRuns.keys()];
    const rows = [...globalThis.__piSubagentRuns.values()].map((entry) => ({ ...entry, run: { ...entry.run } }));

    const snapshot = subagentDebugSnapshot("parent");
    assert.deepEqual(snapshot.runs.map((run) => run.sessionId), ["grandchild", "child"]);
    assert.deepEqual(snapshot.runs[0], {
      sessionId: "grandchild",
      parentSessionId: "child",
      status: "running",
      profile: "Explore",
      background: true,
      resumed: false,
      dispatchedAt: 2_000,
      abortRequested: false,
      mcpWaiting: true,
    });
    assert.equal(snapshot.runs[1].abortRequested, true);
    assert.deepEqual(snapshot.notifications, [
      { sessionId: "done-child", parentSessionId: "child", since: 3_000 },
      { sessionId: "old-child", parentSessionId: "parent", since: null },
    ]);
    assert.deepEqual(subagentDebugSnapshot("grandchild"), { runs: [], notifications: [] });
    assert.equal(subagentDebugSnapshot().runs.length, 3);
    assert.equal(subagentDebugSnapshot().notifications.length, 3);

    const json = JSON.stringify([subagentDebugSnapshot(), snapshot]);
    for (const secret of ["secret task", "secret result", "secret provider", "/secret/", "secret-branch"]) {
      assert.ok(!json.includes(secret), secret);
    }
    // Read as they are: nothing cancelled, aborted, removed or reordered.
    assert.deepEqual(calls, []);
    assert.equal(mcpWait.signal.aborted, false);
    assert.deepEqual([...globalThis.__piSubagentRuns.keys()], keys);
    assert.deepEqual([...globalThis.__piSubagentRuns.values()], rows);
    assert.equal(globalThis.__piSubagentParentNotifications.size, 3);
  } finally {
    globalThis.__piSubagentRuns = previousRuns;
    globalThis.__piSubagentParentNotifications = previousNotifications;
  }
});

test("the debug snapshot creates neither table when no run was ever stored", () => {
  const previousRuns = globalThis.__piSubagentRuns;
  const previousNotifications = globalThis.__piSubagentParentNotifications;
  try {
    globalThis.__piSubagentRuns = undefined;
    globalThis.__piSubagentParentNotifications = undefined;
    assert.deepEqual(subagentDebugSnapshot("parent"), { runs: [], notifications: [] });
    assert.deepEqual(subagentDebugSnapshot(), { runs: [], notifications: [] });
    assert.equal(globalThis.__piSubagentRuns, undefined);
    assert.equal(globalThis.__piSubagentParentNotifications, undefined);
  } finally {
    globalThis.__piSubagentRuns = previousRuns;
    globalThis.__piSubagentParentNotifications = previousNotifications;
  }
});

test("a parent notification shows in the debug snapshot from the moment its delivery starts", async () => {
  const ready = Promise.withResolvers();
  const parent = {
    cwd: "/tmp",
    sessionFile: "/tmp/parent.jsonl",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: () => ready.promise,
    inner: { sendCustomMessage: async () => {} },
  };
  const controller = createSubagentController({
    getSession: () => parent,
    registerSession: () => {},
    reopenSession: async () => parent,
    resolveSessionPath: async () => "/tmp/parent.jsonl",
    invalidateSessionList: () => {},
  });
  const before = Date.now();
  const notifying = controller.extensionRuntime.notifyParent(completedRun());
  const [pending] = subagentDebugSnapshot("parent-session").notifications;
  assert.equal(pending.sessionId, "child-session");
  assert.equal(pending.parentSessionId, "parent-session");
  assert.ok(pending.since >= before && pending.since <= Date.now(), String(pending.since));
  ready.resolve();
  await notifying;
  assert.deepEqual(subagentDebugSnapshot("parent-session").notifications, []);
});

test("running progress reads only the resumed run, only for its parent, and never consumes the report", async () => {
  let promptStarted;
  const started = new Promise((resolve) => { promptStarted = resolve; });
  let finishPrompt;
  const promptDone = new Promise((resolve) => { finishPrompt = resolve; });
  let childRunning = false;
  const legacyMetadata = {
    version: 1,
    parentSessionId: "parent-progress",
    parentSessionPath: "/tmp/parent-progress.jsonl",
    parentToolCallId: "old-call",
    profile: "explore",
    description: "old task",
    task: "old",
    runInBackground: true,
    createdAt: "2000-01-01T00:00:00.000Z",
    resourceSnapshot: { version: 1, appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
  };
  const entries = [
    { type: "custom", customType: "pi-web:subagent", data: legacyMetadata },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "OLD_RUN_TEXT" }], stopReason: "stop" } },
    { type: "custom", customType: "pi-web:subagent-result", data: { version: 1, status: "completed", completedAt: "2000-01-01T00:01:00.000Z", result: "OLD_RESULT" } },
  ];
  const childInner = {
    sessionId: "child-progress",
    sessionFile: "/tmp/child-progress.jsonl",
    sessionManager: {
      getEntries: () => entries,
      appendCustomEntry: (type, data) => entries.push({ type: "custom", customType: type, data }),
      getSessionName: () => sessionNameOf(entries),
    },
    setSessionName: (name) => entries.push({ type: "session_info", name }),
    getActiveToolNames: () => ["read", "bash"],
    prompt: async () => {
      childRunning = true;
      entries.push({
        type: "message",
        message: {
          role: "assistant",
          stopReason: "toolUse",
          content: [
            { type: "thinking", thinking: "PRIVATE_THINKING" },
            { type: "text", text: "NEW_STEP_TEXT" },
            { type: "toolCall", id: "new-call", name: "read", arguments: { path: "new.ts" } },
          ],
        },
      });
      entries.push({
        type: "message",
        message: {
          role: "toolResult", toolCallId: "new-call", toolName: "read",
          content: [{ type: "text", text: "NEW_RESULT" }], isError: false,
        },
      });
      promptStarted();
      await promptDone;
      entries.push(assistantReply("NEW_FINAL_ANSWER"));
      childRunning = false;
    },
    abort: async () => {},
  };
  const activeTools = [{ toolName: "edit", args: { path: "live.ts" }, elapsedMs: 1234 }];
  const child = {
    inner: childInner,
    sessionFile: childInner.sessionFile,
    cwd: tmpdir(),
    isAlive: () => true,
    isRunning: () => childRunning,
    waitUntilReady: async () => {},
    getActiveToolExecutions: () => activeTools,
  };
  const delivered = [];
  const parent = {
    inner: {
      sessionManager: { getSessionId: () => "parent-progress", getEntries: () => [] },
      sendCustomMessage: async (message, options) => delivered.push({ message, options }),
    },
    sessionFile: "/tmp/parent-progress.jsonl",
    cwd: "/tmp",
    isAlive: () => true,
    isRunning: () => false,
    waitUntilReady: async () => {},
  };
  const controller = createSubagentController({
    getSession: (id) => id === "child-progress" ? child : id === "parent-progress" ? parent : undefined,
    registerSession: () => {},
    reopenSession: async () => child,
    resolveSessionPath: async () => child.sessionFile,
    invalidateSessionList: () => {},
    isBuiltInSubagentsEnabled: () => true,
  });

  const execution = await controller.extensionRuntime.resume({
    parentContext: parent.inner,
    parentToolCallId: "new-parent-call",
    sessionId: "child-progress",
    task: "continue this",
    description: "Continue task",
    runInBackground: true,
  });
  await started;

  const progress = controller.extensionRuntime.getProgress("child-progress", "parent-progress");
  assert.ok(progress);
  assert.equal(progress.status, "running");
  assert.equal(progress.assistantText, "NEW_STEP_TEXT");
  assert.ok(!progress.assistantText.includes("OLD_RUN_TEXT"));
  assert.ok(!progress.assistantText.includes("PRIVATE_THINKING"));
  assert.equal(progress.completedToolCalls, 1);
  assert.equal(progress.failedToolCalls, 0);
  assert.deepEqual(progress.runningTools, [{ toolName: "edit", args: '{"path":"live.ts"}', elapsedMs: 1234 }]);
  assert.deepEqual(progress.recentTools, [{
    toolName: "read", args: '{"path":"new.ts"}', isError: false, result: "NEW_RESULT",
  }]);
  // The resumed run's clock starts at this run, not the session's original creation time.
  assert.ok(progress.elapsedMs >= 0 && progress.elapsedMs < 10_000);
  // Not even a parent id mismatch reads the run, and the runtime checks again.
  assert.equal(controller.extensionRuntime.getProgress("child-progress", "other-session"), null);
  assert.equal(controller.extensionRuntime.getProgress("child-progress", ""), null);
  // Reading progress left the live run untouched and still running.
  const again = controller.extensionRuntime.getProgress("child-progress", "parent-progress");
  assert.equal(again.assistantText, "NEW_STEP_TEXT");
  assert.equal(again.completedToolCalls, 1);
  assert.equal((await controller.extensionRuntime.get("child-progress")).status, "running");
  assert.deepEqual(delivered, []);

  finishPrompt();
  const result = await execution.completion;
  assert.equal(result.status, "completed");
  assert.equal(result.result, "NEW_FINAL_ANSWER");
  // Reading progress did not mark the result consumed, so the completion report still arrives.
  await controller.extensionRuntime.notifyParent(result);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].message.content, /NEW_FINAL_ANSWER/);
});
