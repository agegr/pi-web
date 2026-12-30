import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { transcriptTailStart } = await jiti.import("./transcript-tail.ts");

const prompt = { role: "user", content: "go" };
const call = { role: "assistant", content: [{ type: "text", text: "a step ".repeat(200) }, { type: "toolCall", toolCallId: "t", toolName: "bash", input: {} }] };
const result = { role: "toolResult", toolCallId: "t", content: [{ type: "text", text: "output ".repeat(9000) }] };
const answer = (lines) => ({ role: "assistant", content: [{ type: "text", text: "A line of the answer, as wide as the column is, more or less, ninety characters of it here.\n".repeat(lines) }] });
const start = (messages, { from = 0, live = false, height = 1000 } = {}) => transcriptTailStart(messages, from, (index) => messages[index].role === "user", live, height);

test("starts at the turn whose answers fill the height, finished turns whole", () => {
  const turn = [prompt, call, result, call, result, answer(20)];
  const messages = Array.from({ length: 6 }, () => turn).flat();
  // An answer of 20 lines is about 660 px; the steps above it are folded away.
  assert.equal(start(messages), 24);
  assert.equal(start(messages, { height: 100 }), 30);
  assert.equal(start(messages, { height: 1e6 }), 0);
});

test("a running turn shows its steps, so it may start inside", () => {
  const messages = [prompt, ...Array.from({ length: 40 }, () => [call, result]).flat()];
  const at = start(messages, { live: true });
  assert.equal(messages[at].role, "assistant", "never at a result, which shows in its call");
  assert.ok(at > 60 && at < 78, String(at));
  // The same steps in a turn that ended without an answer: whole.
  assert.equal(start(messages), 0);
});

test("a short transcript and one inside its window render at once", () => {
  assert.equal(start([prompt, answer(200), prompt, answer(200)]), 0);
  const messages = [prompt, answer(5), ...Array.from({ length: 6 }, () => [prompt, answer(200)]).flat()];
  assert.equal(start(messages, { from: 2 }), 2, "12 messages from there on");
  assert.equal(start([...messages, prompt, answer(1)], { from: 2, height: 1e6 }), 2);
});
