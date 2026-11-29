import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { groupAdjacentToolCalls, responseToolFamily, toolCallFamily } = await jiti.import("./tool-call-runs.ts");

/** The blocks a stored response can be written from. */
const call = (toolName, id = `${toolName}-1`) => ({ type: "toolCall", toolCallId: id, toolName, input: {} });
const words = (text = "A real answer.") => ({ type: "text", text });
const thought = (thinking = "worked") => ({ type: "thinking", thinking });
/** Stored responses in order, grouped the way the chat reads them. */
const groupsOf = (responses) => groupAdjacentToolCalls(responses, responseToolFamily);

test("families cover the tools that actually run", () => {
  assert.equal(toolCallFamily("bash"), "execute");
  assert.equal(toolCallFamily("Bash"), "execute");
  assert.equal(toolCallFamily("powershell"), "execute");
  assert.equal(toolCallFamily("read"), "explore");
  assert.equal(toolCallFamily("grep"), "explore");
  assert.equal(toolCallFamily("glob"), "explore");
  assert.equal(toolCallFamily("ls"), "explore");
  assert.equal(toolCallFamily("edit"), "changes");
  assert.equal(toolCallFamily("write"), "changes");
  assert.equal(toolCallFamily("apply_patch"), "changes");
  assert.equal(toolCallFamily("codemode"), "codemode");
  assert.equal(toolCallFamily("Agent"), "subagent");
  assert.equal(toolCallFamily("get_subagent_result"), "subagent");
  assert.equal(toolCallFamily("mcp__docs__search"), "other");
});

test("adjacent calls of one family merge, a singleton does not", () => {
  const groups = groupsOf([[call("bash")], [call("bash")], [call("read")]]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].kind, "run");
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[0].callCount, 2);
  assert.equal(groups[0].family, "execute");
  assert.equal(groups[1].kind, "single");
  assert.equal(groups[1].family, "explore");
});

test("one response asking for several calls stands for all of them", () => {
  // A response that asks for parallel calls is one message holding several
  // toolCall blocks; the run's count has to say so.
  const groups = groupsOf([[call("bash"), call("bash", "bash-2"), call("bash", "bash-3")]]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, "run");
  assert.equal(groups[0].callCount, 3);
  assert.equal(groups[0].items.length, 1);
});

test("a run's count is its calls, not its members", () => {
  const groups = groupsOf([
    [call("bash"), call("bash", "bash-2")],
    [call("bash", "bash-3")],
    [call("bash", "bash-4"), call("bash", "bash-5"), call("bash", "bash-6")],
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, "run");
  assert.equal(groups[0].callCount, 6);
  assert.equal(groups[0].items.length, 3);
});

test("the model's own words end a run", () => {
  const groups = groupsOf([[call("bash")], [words()], [call("bash")]]);
  assert.equal(groups.length, 3);
  assert.ok(groups.every((group) => group.kind === "single"));
});

test("words beside the calls end a run too, wherever they sit", () => {
  const groups = groupsOf([[words(), call("bash")], [call("bash", "bash-2")]]);
  assert.ok(groups.every((group) => group.kind === "single"));
});

test("a thought beside the calls is commentary, and does not end a run", () => {
  // A reasoning provider writes the thought and the calls in one response, so
  // treating the thought as a block of its own would end every run it started.
  const groups = groupsOf([[thought(), call("bash")], [thought(), call("bash", "bash-2")]]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, "run");
  assert.equal(groups[0].callCount, 2);
});

test("a response that is nothing but a thought stands alone", () => {
  const groups = groupsOf([[call("bash")], [thought()], [call("bash", "bash-2")]]);
  assert.equal(groups.length, 3);
  assert.ok(groups.every((group) => group.kind === "single"));
});

test("a change of family ends a run", () => {
  const groups = groupsOf([[call("read")], [call("bash")], [call("read", "read-2")]]);
  assert.equal(groups.length, 3);
  assert.ok(groups.every((group) => group.kind === "single"));
});

test("a response mixing families stands alone", () => {
  const groups = groupsOf([[call("bash"), call("read")]]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, "single");
  assert.equal(groups[0].family, "other");
});

test("a family that reads differently every time is never merged", () => {
  const groups = groupsOf([[call("mcp__docs__search")], [call("mcp__docs__search", "mcp__docs__search-2")]]);
  assert.equal(groups.length, 2);
  assert.ok(groups.every((group) => group.kind === "single"));
});

test("a run's identity is its first member, so a growing run keeps it", () => {
  const first = [call("bash")];
  const groups = groupsOf([first, [call("bash", "bash-2")]]);
  assert.equal(groups[0].first, first);
});

test("the minimum run length counts calls, not members", () => {
  const items = [[call("bash")], [call("bash", "bash-2")], [call("bash", "bash-3")]];
  assert.equal(groupAdjacentToolCalls(items, responseToolFamily, { minRunLength: 3 })[0].kind, "run");
  assert.equal(groupAdjacentToolCalls(items, responseToolFamily, { minRunLength: 4 }).length, 3);
  // one response holding three calls is a run on its own
  const parallel = [[call("bash"), call("bash", "bash-2"), call("bash", "bash-3")]];
  assert.equal(groupAdjacentToolCalls(parallel, responseToolFamily, { minRunLength: 3 })[0].kind, "run");
});

test("a stretch of mixed families groups the way it reads", () => {
  const items = [
    [call("read")],
    [call("read", "read-2")],
    [call("read", "read-3")],
    [call("bash")],
    [call("read", "read-4")],
  ];
  const groups = groupAdjacentToolCalls(items, responseToolFamily);
  assert.deepEqual(groups.map((group) => [group.kind, group.items.length]), [
    ["run", 3],
    ["single", 1],
    ["single", 1],
  ]);
});

test("a long stretch of parallel calls collapses to one row", () => {
  // What a heavy turn looks like now: many responses, several calls each, one row.
  const items = Array.from({ length: 12 }, (_, index) => [call("bash"), call("bash", `bash-${index}`)]);
  const groups = groupAdjacentToolCalls(items, responseToolFamily);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, "run");
  assert.equal(groups[0].callCount, 24);
  assert.equal(groups[0].items.length, 12);
});

test("a stretch being written groups exactly as a finished one does", () => {
  // The group holds the whole stretch, written or not: a run being written shows
  // one row however long it gets, and what the current step is, is one click away.
  const growing = [[call("bash")], [call("bash", "bash-2")], [call("bash", "bash-3")]];
  const groups = groupAdjacentToolCalls(growing, responseToolFamily);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].callCount, 3);
});

test("a response with no calls of its own brings nothing to a run", () => {
  assert.deepEqual(responseToolFamily([]), { family: null, callCount: 0 });
  assert.deepEqual(responseToolFamily([thought()]), { family: null, callCount: 0 });
  assert.deepEqual(responseToolFamily([words()]), { family: null, callCount: 0 });
  const single = responseToolFamily([call("bash")]);
  assert.deepEqual(single, { family: "execute", callCount: 1, toolName: "bash" });
});
