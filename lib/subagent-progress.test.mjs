import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { buildSubagentProgress, subagentProgressText } = await createJiti(import.meta.url).import("./subagent-progress.ts");

const run = { sessionId: "child" };
const assistant = (id, ...content) => ({ type: "message", id, message: { role: "assistant", content, stopReason: "toolUse" } });
const text = (value) => ({ type: "text", text: value });
const result = (id, isError = false) => ({ type: "message", id, message: { role: "toolResult", content: [text("output")], isError } });
const progressOf = (entries, options = {}) => buildSubagentProgress({ entries, from: 0, activeTools: [], elapsedMs: 65_000, ...options });

test("progress is this run's text without thinking, its call counts and the calls running now", () => {
  const progress = progressOf([
    assistant("old", text("EARLIER_RUN")),
    assistant("a1", { type: "thinking", thinking: "SECRET" }, text("STEP_ONE"), { type: "toolCall", id: "c1", name: "read", arguments: {} }),
    result("r1"),
    assistant("a2", text("STEP_TWO"), { type: "toolCall", id: "c2", name: "bash", arguments: {} }),
    result("r2", true),
  ], { from: 1, activeTools: [{ toolName: "edit", args: { path: "src/b.ts" }, elapsedMs: 2_345 }] });

  assert.equal(subagentProgressText(run, progress), [
    "Subagent child is running (1m 5s).",
    "Tool calls: 2 completed (1 failed), 1 running.",
    '- edit (2s): {"path":"src/b.ts"}',
    "",
    "Text so far:",
    "STEP_ONE\n\nSTEP_TWO",
  ].join("\n"));
});

test("progress reads messages as pi projects them: edited, or dropped before a retry", () => {
  const progress = progressOf([
    assistant("draft", text("DRAFT")),
    assistant("dropped", text("DROPPED")),
    { type: "context_edit", id: "e1", targetId: "draft", replacement: { content: "EDITED" } },
    { type: "context_edit", id: "e2", targetId: "dropped", replacement: null },
  ]);
  assert.equal(progress.text, "EDITED");
});

test("a long run's progress stays short and keeps its newest text", () => {
  const activeTools = Array.from({ length: 20 }, (_, index) => ({ toolName: `tool-${index}`, args: { payload: "p".repeat(5_000) }, elapsedMs: 0 }));
  const shown = subagentProgressText(run, progressOf([assistant("a", text(`START${"x".repeat(50_000)}END`))], { activeTools }));
  assert.ok(shown.length < 6_000, `${shown.length} characters`);
  assert.match(shown, /20 running/);
  assert.match(shown, /xEND$/);
  assert.doesNotMatch(shown, /START/);
});

test("a run with no output yet has only its status and counts", () => {
  assert.equal(subagentProgressText(run, progressOf([])), "Subagent child is running (1m 5s).\nTool calls: 0 completed (0 failed), 0 running.");
});
