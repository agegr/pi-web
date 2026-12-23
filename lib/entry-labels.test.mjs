import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { labelsByMessage, readEntryLabels } = await jiti.import("./entry-labels.ts");

const read = (sm) => readEntryLabels(sm.getEntries(), (entryId) => sm.getLabel(entryId));

function session() {
  const sm = SessionManager.inMemory("/tmp");
  const question = sm.appendMessage({ role: "user", content: "question", timestamp: 1 });
  const answer = sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 2 });
  return { sm, question, answer };
}

test("a session without labels has none to show", () => {
  assert.equal(read(session().sm), undefined);
});

test("the newest label for an entry wins, as pi resolves it", () => {
  const { sm, question, answer } = session();
  sm.appendLabelChange(answer, "first");
  sm.appendLabelChange(question, "start");
  sm.appendLabelChange(answer, "second");
  assert.deepEqual(read(sm), { [answer]: "second", [question]: "start" });
});

test("a cleared label removes the entry's label, and a later one brings it back", () => {
  const { sm, question, answer } = session();
  sm.appendLabelChange(answer, "keep");
  sm.appendLabelChange(question, "gone");
  sm.appendLabelChange(question, undefined);
  assert.deepEqual(read(sm), { [answer]: "keep" });
  sm.appendLabelChange(answer, "");
  assert.equal(read(sm), undefined);
  sm.appendLabelChange(answer, "again");
  assert.deepEqual(read(sm), { [answer]: "again" });
});

test("a label on an entry of another branch is still the session's", () => {
  const { sm, question, answer } = session();
  sm.appendLabelChange(answer, "old branch");
  sm.branch(question);
  sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "other answer" }], timestamp: 3 });
  assert.deepEqual(read(sm), { [answer]: "old branch" });
});

const user = (text) => ({ role: "user", content: text });
const call = (id) => ({ role: "assistant", content: [{ type: "toolCall", toolCallId: id, toolName: "bash", input: {} }] });
const result = (id) => ({ role: "toolResult", toolCallId: id, toolName: "bash", content: [], isError: false });
const reply = (text) => ({ role: "assistant", content: [{ type: "text", text }] });

test("each message gets its entry's labels; none at all when the session has none", () => {
  const messages = [user("q"), reply("a"), user("q2"), reply("a2")];
  const entryIds = ["u1", "a1", "u2", "a2"];
  assert.equal(labelsByMessage(messages, entryIds, undefined), undefined);
  assert.equal(labelsByMessage(messages, entryIds, { other: "elsewhere" }), undefined);
  assert.deepEqual(labelsByMessage(messages, entryIds, { u1: "start", a2: "done" }), [["start"], undefined, undefined, ["done"]]);
});

test("a tool result's label goes to the message that made the call; an unloaded call keeps it in place", () => {
  const messages = [user("q"), call("c1"), result("c1"), call("c2"), result("c2"), result("c0"), reply("a")];
  const entryIds = ["u1", "a1", "r1", "a2", "r2", "r0", "a3"];
  assert.deepEqual(
    labelsByMessage(messages, entryIds, { r1: "first result", a1: "the call", r0: "unloaded call" }),
    [undefined, ["the call", "first result"], undefined, undefined, undefined, ["unloaded call"], undefined],
  );
});

test("a message sent this run, without an entry id yet, has no label", () => {
  assert.equal(labelsByMessage([user("q")], [undefined], { undefined: "x" }), undefined);
});
