import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createJiti } from "jiti";

const { createSubagentExtension } = await createJiti(import.meta.url).import("./subagent-extension.ts");

const CONTROL_TOOLS = ["Agent", "get_subagent_result", "steer_subagent", "stop_subagent"];

// Only `get` answers, so the test can tell a call the model issued itself from one that reached
// the runtime from a script.
function recordingRuntime(getParentId = () => "parent-session") {
  const calls = [];
  const refuse = (name) => async () => {
    calls.push(name);
    throw new Error(`${name} must not run`);
  };
  return {
    calls,
    runtime: {
      start: refuse("start"),
      resume: refuse("resume"),
      async get(sessionId) {
        calls.push(`get:${sessionId}`);
        return {
          sessionId,
          sessionPath: "/tmp/child.jsonl",
          parentSessionId: getParentId(),
          parentToolCallId: "model-call",
          profile: "explore",
          description: "Find parser",
          task: "Find the parser",
          runInBackground: false,
          status: "completed",
          result: "The parser is in lib/parse.ts.",
          createdAt: "2026-01-01T00:00:00.000Z",
          completedAt: "2026-01-01T00:00:01.000Z",
        };
      },
      steer: refuse("steer"),
      abort: refuse("abort"),
      notifyParent: refuse("notifyParent"),
      markResultConsumed: () => calls.push("markResultConsumed"),
    },
  };
}

// Stands in for codemode: a direct tool that calls other tools through `ctx.executeTool()`.
function nestedCallerExtension(outcomes) {
  return (pi) => {
    pi.registerTool({
      name: "echo",
      label: "echo",
      description: "Return the text it was given.",
      parameters: Type.Object({ text: Type.String() }),
      async execute(_toolCallId, params) {
        return { content: [{ type: "text", text: params.text }], details: undefined };
      },
    });
    pi.registerTool({
      name: "script",
      label: "script",
      description: "Call other tools the way a codemode script does.",
      parameters: Type.Object({}),
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
        const calls = [
          ["echo", { text: "nested calls work" }],
          ["Agent", { prompt: "Find the parser", description: "Find parser" }],
          ["get_subagent_result", { agent_id: "child-session" }],
          ["steer_subagent", { agent_id: "child-session", message: "Stop" }],
          ["stop_subagent", { agent_id: "child-session" }],
        ];
        for (const [name, args] of calls) {
          const outcome = await ctx.executeTool(name, args);
          outcomes.push({
            name,
            isError: outcome.isError,
            text: outcome.result.content.map((block) => block.text).join(""),
          });
        }
        return { content: [{ type: "text", text: "script done" }], details: undefined };
      },
    });
  };
}

async function createSession(dir, faux, extensionFactories) {
  const modelRuntime = await ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd: dir,
    agentDir: dir,
    settingsManager: SettingsManager.inMemory(),
    modelRuntime,
    resourceLoaderOptions: {
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories,
    },
  });
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(dir),
    model: faux.getModel("faux-model"),
  });
  return session;
}

function textOf(message) {
  return message.content.map((block) => block.text ?? "").join("");
}

// A codemode script must not start, collect, steer or stop subagents: a run started from a script
// would carry a nested parentToolCallId that no transcript entry has, so the chat could not
// link to its session. The model itself keeps all four tools and can still call them.
test("subagent control tools are declared to the model but cannot be called from another tool", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-exposure-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { calls, runtime } = recordingRuntime(() => session.sessionId);
    const outcomes = [];
    session = await createSession(dir, faux, [
      createSubagentExtension(runtime, () => []),
      nestedCallerExtension(outcomes),
    ]);

    const toolsByName = new Map(session.getAllTools().map((tool) => [tool.name, tool]));
    for (const name of CONTROL_TOOLS) assert.equal(toolsByName.get(name)?.exposure, "model-only", name);
    const active = session.getActiveToolNames();
    for (const name of CONTROL_TOOLS) assert.ok(active.includes(name), `${name} should be active`);
    const callable = session.getCallableToolNames();
    assert.ok(callable.includes("echo"));
    for (const name of CONTROL_TOOLS) assert.ok(!callable.includes(name), `${name} should not be callable`);

    let declared = [];
    faux.setResponses([
      (context) => {
        declared = getCurrentTools(context.messages).map((tool) => tool.name);
        return fauxAssistantMessage(
          [fauxToolCall("get_subagent_result", { agent_id: "child-session" })],
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage([fauxToolCall("script", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("done")]),
    ]);
    await session.prompt("run the script");

    for (const name of CONTROL_TOOLS) assert.ok(declared.includes(name), `${name} should be declared`);
    const modelResult = session.agent.state.messages.find(
      (message) => message.role === "toolResult" && message.toolName === "get_subagent_result",
    );
    assert.equal(modelResult?.isError, false);
    assert.equal(textOf(modelResult), "Subagent child-session completed.\n\nThe parser is in lib/parse.ts.");
    assert.deepEqual(outcomes, [
      { name: "echo", isError: false, text: "nested calls work" },
      { name: "Agent", isError: true, text: "Tool Agent not found" },
      { name: "get_subagent_result", isError: true, text: "Tool get_subagent_result not found" },
      { name: "steer_subagent", isError: true, text: "Tool steer_subagent not found" },
      { name: "stop_subagent", isError: true, text: "Tool stop_subagent not found" },
    ]);
    // Only the model's own call reached the runtime and consumed the terminal result.
    assert.deepEqual(calls, ["get:child-session", "markResultConsumed"]);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Agent resume rejects the remaining creation overrides before dispatch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-resume-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { calls, runtime } = recordingRuntime();
    const completed = await runtime.get("child-session");
    runtime.resume = async (request) => {
      calls.push(`resume:${request.sessionId}`);
      return { run: completed, completion: Promise.resolve(completed) };
    };
    session = await createSession(dir, faux, [createSubagentExtension(runtime, () => [])]);
    const params = { resume: "child-session", prompt: "Continue the task.", description: "Continue fixture" };
    const invoke = async (options) => {
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("Agent", { ...params, ...options })], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxText("done")]),
      ]);
      await session.prompt("Continue the existing child.");
      return session.agent.state.messages.findLast(
        (message) => message.role === "toolResult" && message.toolName === "Agent",
      );
    };

    // `model` is offered on a new subagent, so a resume call can carry it; it must still be rejected
    // rather than silently switching the model under the resumed session.
    for (const override of [
      { model: "different-provider/different-model" }, { input_files: ["fact.txt"] }, { isolation: "worktree" },
    ]) {
      const rejected = await invoke(override);
      const name = Object.keys(override)[0];
      assert.equal(rejected?.isError, true, `${name} must not be silently ignored.`);
      assert.match(textOf(rejected), new RegExp(name));
      assert.deepEqual(calls, ["get:child-session"]);
    }

    // Empty defaults stay compatible, and so do the keys the tool no longer offers: a call written
    // against the old schema still validates, and the resumed child keeps its own settings.
    const result = await invoke({
      model: "", input_files: [], isolation: "", run_in_background: false,
      thinking: "low", max_turns: 8, inherit_context: true,
    });
    assert.equal(result?.isError, false);
    assert.match(textOf(result), /Subagent child-session completed/);
    assert.deepEqual(calls, ["get:child-session", "resume:child-session"]);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Agent exposes only the parameters the model can choose correctly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-schema-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { runtime } = recordingRuntime();
    session = await createSession(dir, faux, [createSubagentExtension(runtime, () => [])]);
    const agent = session.getAllTools().find((tool) => tool.name === "Agent");
    assert.deepEqual(Object.keys(agent.parameters.properties).sort(), [
      "description", "input_files", "isolation", "model", "prompt", "resume", "run_in_background", "subagent_type", "wait_timeout",
    ]);
    const resultTool = session.getAllTools().find((tool) => tool.name === "get_subagent_result");
    for (const tool of [agent, resultTool]) {
      assert.equal(tool.parameters.properties.wait_timeout.type, "integer");
      assert.equal(tool.parameters.properties.wait_timeout.minimum, 1);
      assert.ok(!tool.parameters.required.includes("wait_timeout"));
    }
    // The profile owns these; a model that guessed one used to win over the configured value.
    for (const removed of ["thinking", "max_turns", "inherit_context"]) {
      assert.equal(agent.parameters.properties[removed], undefined, `${removed} must not be offered.`);
    }
    // A string, not a "worktree" literal: a model that fills every optional field with "" must still
    // be able to start a subagent.
    assert.equal(agent.parameters.properties.isolation.type, "string");
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a session with the subagent feature switched off registers no control tools", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-disabled-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { runtime } = recordingRuntime();
    session = await createSession(dir, faux, [createSubagentExtension(runtime, () => [], () => false)]);

    const names = session.getAllTools().map((tool) => tool.name);
    for (const name of CONTROL_TOOLS) assert.ok(!names.includes(name), `${name} should not be registered`);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
