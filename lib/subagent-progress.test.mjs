import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  buildSubagentProgress,
  subagentProgressText,
  SUBAGENT_PROGRESS_MAX_CHARS,
  SUBAGENT_PROGRESS_ASSISTANT_MAX_CHARS,
  SUBAGENT_PROGRESS_TOOL_ARGS_MAX_CHARS,
  SUBAGENT_PROGRESS_TOOL_RESULT_MAX_CHARS,
  SUBAGENT_PROGRESS_RECENT_TOOLS_MAX,
} = await createJiti(import.meta.url).import("./subagent-progress.ts");

const run = {
  sessionId: "child-session",
  sessionPath: "/tmp/child.jsonl",
  parentSessionId: "parent-session",
  parentToolCallId: "call",
  profile: "explore",
  description: "Inspect",
  task: "Inspect",
  runInBackground: true,
  status: "running",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const assistant = (id, content, stopReason = "toolUse") => ({
  type: "message",
  id,
  message: { role: "assistant", content, stopReason },
});
const toolResult = (id, toolCallId, toolName, text, isError = false) => ({
  type: "message",
  id,
  message: { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError },
});

test("progress snapshot keeps latest assistant text without thinking, tool counts and active tools", () => {
  const entries = [
    assistant("old", [{ type: "text", text: "PREVIOUS_RUN_TEXT" }]),
    assistant("a1", [
      { type: "thinking", thinking: "SECRET_THINKING" },
      { type: "text", text: "STEP_ONE" },
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/a.ts" } },
    ]),
    toolResult("r1", "call-1", "read", "FILE_A_CONTENT"),
    assistant("a2", [
      { type: "text", text: "STEP_TWO" },
      { type: "toolCall", id: "call-2", name: "bash", arguments: { command: "npm test" } },
    ]),
    toolResult("r2", "call-2", "bash", "TESTS_FAILED", true),
  ];
  const progress = buildSubagentProgress({
    status: "running",
    entries,
    from: 1,
    activeTools: [{ toolName: "edit", args: { path: "src/b.ts" }, elapsedMs: 2345 }],
    elapsedMs: 65_000,
  });

  assert.equal(progress.assistantText, "STEP_ONE\n\nSTEP_TWO");
  assert.ok(!progress.assistantText.includes("SECRET_THINKING"));
  assert.ok(!progress.assistantText.includes("PREVIOUS_RUN_TEXT"));
  assert.equal(progress.completedToolCalls, 2);
  assert.equal(progress.failedToolCalls, 1);
  assert.deepEqual(progress.runningTools, [{
    toolName: "edit",
    args: '{"path":"src/b.ts"}',
    elapsedMs: 2345,
  }]);
  assert.equal(progress.recentTools.length, 2);
  assert.deepEqual(progress.recentTools[0], {
    toolName: "bash",
    args: '{"command":"npm test"}',
    isError: true,
    result: "TESTS_FAILED",
  });
  assert.deepEqual(progress.recentTools[1], {
    toolName: "read",
    args: '{"path":"src/a.ts"}',
    isError: false,
    result: "FILE_A_CONTENT",
  });
  assert.equal(progress.omittedRecentTools, undefined);

  const text = subagentProgressText(run, progress);
  assert.match(text, /^Subagent child-session is running\./);
  assert.match(text, /Elapsed: 1m 5s\./);
  assert.match(text, /Tool calls: 2 completed \(1 failed\), 1 running\./);
  assert.match(text, /Running tools:\n- edit \(2\.3s\): \{"path":"src\/b\.ts"\}/);
  assert.match(text, /Recent assistant text:\nSTEP_ONE\n\nSTEP_TWO/);
  assert.match(text, /- bash\(\{"command":"npm test"\}\) \[failed\] => TESTS_FAILED/);
  assert.match(text, /- read\(\{"path":"src\/a\.ts"\}\) => FILE_A_CONTENT/);
  assert.doesNotMatch(text, /SECRET_THINKING|PREVIOUS_RUN_TEXT/);
});

test("progress applies context edits as pi projects the run's messages", () => {
  const entries = [
    assistant("draft", [
      { type: "text", text: "ORIGINAL_DRAFT" },
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "old.ts" } },
    ]),
    toolResult("res", "call-1", "read", "ORIGINAL_RESULT"),
    assistant("omitted", [
      { type: "text", text: "OMITTED_DRAFT" },
      { type: "toolCall", id: "call-2", name: "bash", arguments: { command: "secret" } },
    ]),
    toolResult("res-2", "call-2", "bash", "OMITTED_RESULT"),
    { type: "context_edit", id: "edit-1", targetId: "draft", replacement: { content: [{ type: "text", text: "FIRST_REPLACEMENT" }] } },
    { type: "context_edit", id: "edit-2", targetId: "draft", replacement: { content: [{ type: "text", text: "FINAL_REPLACEMENT" }, { type: "toolCall", id: "call-1", name: "read", arguments: { path: "old.ts" } }] } },
    { type: "context_edit", id: "edit-3", targetId: "res", replacement: { content: "REPLACED_RESULT" } },
    { type: "context_edit", id: "edit-4", targetId: "omitted", replacement: null },
    { type: "context_edit", id: "edit-5", targetId: "res-2", replacement: null },
  ];
  const progress = buildSubagentProgress({
    status: "running",
    entries,
    from: 0,
    activeTools: [],
    elapsedMs: 1000,
  });

  assert.equal(progress.assistantText, "FINAL_REPLACEMENT");
  assert.equal(progress.completedToolCalls, 1);
  assert.equal(progress.failedToolCalls, 0);
  assert.deepEqual(progress.recentTools, [{
    toolName: "read",
    args: '{"path":"old.ts"}',
    isError: false,
    result: "REPLACED_RESULT",
  }]);
  const text = subagentProgressText(run, progress);
  assert.doesNotMatch(text, /ORIGINAL_DRAFT|OMITTED_DRAFT|OMITTED_RESULT|FIRST_REPLACEMENT/);
});

test("progress snapshot bounds assistant text, arguments, results and total length", () => {
  const entries = [];
  entries.push(assistant("long-text", [{
    type: "text",
    text: `OLD_TEXT_START${"x".repeat(6_000)}LATEST_TEXT_END`,
  }], "stop"));
  for (let index = 0; index < 12; index += 1) {
    entries.push(assistant(`a${index}`, [
      { type: "toolCall", id: `call-${index}`, name: `tool-${index}`, arguments: { index, payload: "a".repeat(2_000) } },
    ]));
    entries.push(toolResult(
      `r${index}`,
      `call-${index}`,
      `tool-${index}`,
      `RESULT_${index}_${"r".repeat(2_000)}`,
      index % 6 === 0,
    ));
  }
  const progress = buildSubagentProgress({
    status: "running",
    entries,
    from: 0,
    activeTools: Array.from({ length: 8 }, (_, index) => ({
      toolName: `running-${index}`,
      args: { index, payload: "p".repeat(2_000) },
      elapsedMs: 1234,
    })),
    elapsedMs: 10_000,
  });

  assert.ok(progress.assistantText.length <= SUBAGENT_PROGRESS_ASSISTANT_MAX_CHARS);
  assert.match(progress.assistantText, /LATEST_TEXT_END$/);
  assert.ok(!progress.assistantText.includes("OLD_TEXT_START"));
  assert.equal(progress.completedToolCalls, 12);
  assert.equal(progress.failedToolCalls, 2);
  assert.equal(progress.runningTools.length, 6);
  assert.equal(progress.omittedRunningTools, 2);
  for (const tool of progress.runningTools) {
    assert.ok(tool.args.length <= SUBAGENT_PROGRESS_TOOL_ARGS_MAX_CHARS);
  }
  assert.ok(progress.recentTools.length > 0);
  assert.ok(progress.recentTools.length <= SUBAGENT_PROGRESS_RECENT_TOOLS_MAX);
  assert.equal(progress.recentTools[0].toolName, "tool-11");
  assert.ok(!progress.recentTools.some((tool) => tool.toolName === "tool-0"));
  assert.equal(progress.omittedRecentTools, 12 - progress.recentTools.length);
  for (const tool of progress.recentTools) {
    assert.ok(tool.args.length <= SUBAGENT_PROGRESS_TOOL_ARGS_MAX_CHARS);
    assert.ok(tool.result === undefined || tool.result.length <= SUBAGENT_PROGRESS_TOOL_RESULT_MAX_CHARS);
  }

  const text = subagentProgressText(run, progress);
  assert.ok(text.length <= SUBAGENT_PROGRESS_MAX_CHARS);
  assert.match(text, /Tool calls: 12 completed \(2 failed\), 8 running\./);
  assert.match(text, /LATEST_TEXT_END/);
  assert.match(text, /tool-11/);
  assert.match(text, /earlier completed tool call\(s\) omitted/);
  assert.match(text, /more running tool\(s\) omitted/);
  assert.match(text, /Elapsed: 10s\./);
});

test("parallel tool calls not started yet are not reported active", () => {
  const entries = [
    assistant("a", [
      { type: "text", text: "Reading two files" },
      { type: "toolCall", id: "call-a", name: "read", arguments: { path: "a.ts" } },
      { type: "toolCall", id: "call-b", name: "read", arguments: { path: "b.ts" } },
    ]),
  ];
  const progress = buildSubagentProgress({
    status: "running",
    entries,
    from: 0,
    // Only the first parallel call has emitted tool_execution_start.
    activeTools: [{ toolName: "read", args: { path: "a.ts" }, elapsedMs: 50 }],
    elapsedMs: 500,
  });

  assert.equal(progress.completedToolCalls, 0);
  assert.equal(progress.failedToolCalls, 0);
  assert.deepEqual(progress.runningTools, [{
    toolName: "read",
    args: '{"path":"a.ts"}',
    elapsedMs: 50,
  }]);
  assert.deepEqual(progress.recentTools, []);
  const text = subagentProgressText(run, progress);
  assert.match(text, /1 running/);
  assert.doesNotMatch(text, /b\.ts/);
});
