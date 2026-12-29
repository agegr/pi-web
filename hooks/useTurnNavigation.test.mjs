import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// useTurnNavigation groups a transcript's messages into the minimap's turns.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { getUserPreview, useTurnNavigation } = await jiti.import("./useTurnNavigation.ts");

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

const box = (top) => ({ getBoundingClientRect: () => ({ top }) });
const scrollContainer = {
  current: {
    ...box(0),
    scrollTop: 0,
    scrollHeight: 2000,
    clientHeight: 500,
    firstElementChild: null,
    addEventListener() {},
    removeEventListener() {},
    scrollTo() {},
  },
};

// Each message's key and its row on the page.
const rowsOf = (messages) => {
  const messageKeys = messages.map((_, index) => `m${index}`);
  return { messageKeys, rowElements: new Map(messageKeys.map((key, index) => [key, box(index * 100)])) };
};
const user = (text) => ({ role: "user", content: text });
const call = (id) => ({ role: "assistant", content: [{ type: "toolCall", toolCallId: id, toolName: "bash", input: {} }] });
const result = (id) => ({ role: "toolResult", toolCallId: id, toolName: "bash", content: [], isError: false });
const reply = (text) => ({ role: "assistant", content: [{ type: "text", text }] });

test("a turn gathers the entry labels of all its messages, its tool results' too", () => {
  const messages = [reply("before the page's first turn"), user("q1"), call("c1"), result("c1"), reply("a1"), user("q2"), reply("a2")];
  const turnAnchors = [false, true, false, false, false, true, false];
  const messageLabels = [["lost"], ["prompt"], undefined, ["tool result"], ["answer"], undefined, undefined];
  const hook = renderHook((props) => useTurnNavigation(props), {
    messages,
    turnAnchors,
    messageLabels,
    ...rowsOf(messages),
    scrollContainer,
    getStreamingMessage: () => null,
  });
  assert.deepEqual(hook.result.allNodes.map((node) => node.targetTurn.labels), [["prompt", "tool result", "answer"], []]);
  hook.unmount();
});

test("without labels every turn has none", () => {
  const messages = [user("q1"), reply("a1")];
  const hook = renderHook((props) => useTurnNavigation(props), {
    messages,
    turnAnchors: [true, false],
    ...rowsOf(messages),
    scrollContainer,
    getStreamingMessage: () => null,
  });
  assert.deepEqual(hook.result.allNodes.map((node) => node.targetTurn.labels), [[]]);
  hook.unmount();
});

test("a turn's preview names a skill and a quoted session as the sidebar does", () => {
  const skill = '<skill name="docx" location="/skills/docx/SKILL.md">\nReferences are relative to /skills/docx.\n\nSkill body\n</skill>\n\nwrite a letter';
  const quoted = 'compare with\n\n<session-reference title="Fix login" id="1" path="/s.jsonl" messages="2" omitted="0">\nUser: hi\n</session-reference>';
  assert.equal(getUserPreview({ role: "user", content: skill }), "/skill:docx write a letter");
  assert.equal(getUserPreview({ role: "user", content: [{ type: "text", text: quoted }] }), "compare with\n\n#Fix login");
  assert.equal(getUserPreview({ role: "user", content: "a <skill> in words" }), "a <skill> in words");
});
