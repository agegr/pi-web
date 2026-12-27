import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createEditTool, createReadTool } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { withoutRepeatedDetails, withoutRepeatedToolDetails } = await jiti.import("./tool-result-display.ts");
const { toClientAgentEvent } = await jiti.import("./agent-event-wire.ts");
const { buildSessionContext } = await jiti.import("./session-reader.ts");

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-tool-display-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const OUTPUT = "0123456789abcdef 0123456789abcdef\n".repeat(1_400);

function shellResult() {
  return {
    content: [{ type: "text", text: `${OUTPUT}\n\n[Showing lines 601-2000 of 2000. Full output: /tmp/pi-bash-1.log]` }],
    details: {
      truncation: { content: OUTPUT, truncated: true, truncatedBy: "bytes", totalLines: 2000, outputLines: 1400 },
      fullOutputPath: "/tmp/pi-bash-1.log",
    },
  };
}

function toolMessage(toolName, result) {
  return { role: "toolResult", toolCallId: "call-1", toolName, isError: false, timestamp: 1, ...result };
}

/** Every way a tool result reaches the browser, as the details it carries there. */
function deliveredDetails(toolName, result) {
  const message = toolMessage(toolName, result);
  const base = { toolCallId: "call-1", toolName };
  return {
    update: toClientAgentEvent({ type: "tool_execution_update", ...base, args: {}, partialResult: result }).partialResult.details,
    end: toClientAgentEvent({ type: "tool_execution_end", ...base, isError: false, result }).result.details,
    message: toClientAgentEvent({ type: "message_end", message }).message.details,
    history: buildSessionContext([
      { id: "e0", parentId: null, type: "message", timestamp: "2026-01-01T00:00:00.000Z", message },
    ], "e0").messages[0].details,
  };
}

test("cut output reaches the browser once, on every path, and the result itself is unchanged", () => {
  const result = shellResult();
  const before = JSON.stringify(result);
  for (const [path, details] of Object.entries(deliveredDetails("bash", result))) {
    assert.deepEqual(details, {
      truncation: { truncated: true, truncatedBy: "bytes", totalLines: 2000, outputLines: 1400 },
      fullOutputPath: "/tmp/pi-bash-1.log",
    }, path);
  }
  assert.equal(JSON.stringify(result), before);

  const update = { type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", args: {}, partialResult: result };
  const sent = JSON.stringify(toClientAgentEvent(update)).length;
  assert.ok(sent < JSON.stringify(update).length * 0.55, `${sent} bytes`);
});

test("a finished tool result still starts with its role alone", () => {
  assert.deepEqual(
    toClientAgentEvent({ type: "message_start", message: toolMessage("bash", shellResult()) }),
    { type: "message_start", message: { role: "toolResult" } },
  );
});

test("pi's own read result over the limit loses only the repeated text", async (t) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, "big.txt"), OUTPUT.repeat(3));
  const result = await createReadTool(cwd).execute("call-1", { path: "big.txt" });
  assert.ok(result.details.truncation.content.length > 40_000, "pi repeats the kept text in details");
  const { content, ...counts } = result.details.truncation;
  assert.ok(result.content[0].text.startsWith(content));
  assert.deepEqual(withoutRepeatedDetails("read", result.content, result.details), { truncation: counts });
});

test("pi's own edit result keeps its patch and drops the diff beside it", async (t) => {
  const cwd = tempDir(t);
  writeFileSync(join(cwd, "a.txt"), "one\ntwo\nthree\n");
  const result = await createEditTool(cwd).execute("call-1", { path: "a.txt", edits: [{ oldText: "two", newText: "2" }] });
  assert.equal(typeof result.details.diff, "string");
  const kept = { ...result.details };
  delete kept.diff;
  assert.match(kept.patch, /^\+2$/m);
  assert.deepEqual(withoutRepeatedDetails("edit", result.content, result.details), kept);
});

test("keeps details that say something the result does not", () => {
  const { content, details } = shellResult();
  const other = [{ type: "text", text: "summary of the output" }];
  const same = (toolName, blocks, value) => assert.strictEqual(withoutRepeatedDetails(toolName, blocks, value), value);
  same("bash", other, details); // the text was replaced (an extension's tool_result handler)
  same("bash", [], details);
  same("bash", content, { fullOutputPath: "/tmp/x" });
  same("bash", content, { truncation: { content: "", truncated: true } });
  same("my_shell", content, details); // another extension's tool: its card may read its own details
  same("edit", other, { diff: "+1 x" }); // the only change there is to draw
  same("edit", other, { diff: "+1 x", patch: "" });
  same("bash", content, undefined);

  const user = { role: "user", content: "hi" };
  assert.strictEqual(withoutRepeatedToolDetails(user), user);
  const untouched = toolMessage("bash", { content, details: undefined });
  assert.strictEqual(withoutRepeatedToolDetails(untouched), untouched);
});
