import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ProcessStepsPaneView } = await jiti.import("./ProcessStepsPane.tsx");
const { createStreamingStore } = await jiti.import("@/lib/streaming-message.ts");

const turn = (id, overrides = {}) => ({
  id,
  label: `prompt ${id}`,
  messageCount: 2,
  toolCallCount: 1,
  running: false,
  content: React.createElement("p", { "data-step-row": id }, `step ${id}`),
  ...overrides,
});

function render(turns, selectedTurnId = null) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ProcessStepsPaneView, { turns, selectedTurnId, onSelectTurn() {} })));
}

test("a turn's steps show its label, counts, tool calls and content", () => {
  const html = render([turn("a", { messageCount: 4, toolCallCount: 3, durationMs: 65_000, cost: 0.1234 })], "a");
  assert.match(html, /data-steps-pane=""/);
  assert.match(html, /Turn 1 · prompt a/);
  assert.doesNotMatch(html, /aria-haspopup/, "a single turn is a label, not a picker");
  assert.match(html, /4 messages/);
  assert.match(html, /3 tool calls/);
  assert.match(html, /took 1m 5s/);
  assert.match(html, /\$0\.1234/);
  assert.match(html, /data-step-row="a">step a</);
  assert.match(html, /--stuck-top:-12px/, "sticky headers undo the steps scroller's padding");
  assert.match(html, /--card-stuck-top:-12px/);
  assert.match(html, /class="chat-scroll-to-bottom"/, "the shared scroll-to-latest button starts hidden");
  assert.match(html, /aria-label="Scroll to latest"/);
});

test("several turns offer a switch, and an unknown selection falls back to the newest", () => {
  const html = render([turn("a"), turn("b", { running: true }), turn("c")], "stale-live-key");
  assert.match(html, /<button[^>]*aria-haspopup="(?:menu|dialog)"[^>]*aria-expanded="false"/);
  assert.match(html, /aria-label="Show turn: Turn 3 · prompt c"/);
  assert.doesNotMatch(html, /<select/);
  assert.match(html, /data-step-row="c"/);
  assert.doesNotMatch(html, /data-step-row="a"/);
});

test("a selected turn other than the newest is shown and marked in the switch", () => {
  const html = render([turn("a"), turn("b")], "a");
  assert.match(html, /aria-label="Show turn: Turn 1 · prompt a"/);
  assert.match(html, /data-step-row="a"/);
  assert.doesNotMatch(html, /data-step-row="b"/);
});

test("a run can be opened before the first step without showing zero counts", () => {
  const html = render([turn("live", { running: true, messageCount: 0, toolCallCount: 0, content: null })], "live");
  assert.match(html, /Waiting for the first step/);
  assert.doesNotMatch(html, /0 messages|No steps to show/);
});

function renderStream(content) {
  const store = createStreamingStore();
  store.dispatch({ type: "snapshot", message: { role: "assistant", content } });
  return render([turn("live", { running: true, streamingStore: store })], "live");
}

test("a streamed thought is an expandable step before the message ends", () => {
  const html = renderStream([{ type: "thinking", thinking: "Final check" }]);
  assert.match(html, /data-thinking=""/);
  assert.match(html, /aria-label="Thinking: Final check"/);
  assert.equal(html.match(/data-thinking=""/g)?.length, 1);
});

test("starting the answer keeps the last thought in Steps without leaking answer text", () => {
  const html = renderStream([
    { type: "thinking", thinking: "Final check" },
    { type: "text", text: "Answer in progress" },
  ]);
  assert.match(html, /aria-label="Thinking: Final check"/);
  assert.doesNotMatch(html, /Answer in progress/);
});

test("a text-only stream has no thought card or answer in Steps", () => {
  const html = renderStream([{ type: "text", text: "Only an answer" }]);
  assert.doesNotMatch(html, /data-thinking|Only an answer/);
});

test("a streamed reply that calls a tool shows its text and call in Steps", () => {
  const html = renderStream([
    { type: "thinking", thinking: "Planning" },
    { type: "text", text: "Checking the route first" },
    { type: "toolCall", id: "t1", name: "bash", arguments: { command: "echo route" }, toolCallId: "t1", toolName: "bash", input: { command: "echo route" }, rawInput: "" },
  ]);
  assert.match(html, /data-thinking=""/);
  assert.match(html, /Checking the route first/);
  assert.match(html, /data-tool-state="pending"/);
  assert.match(html, /Generating parameters\.\.\./);
});

test("multiple streamed thoughts keep their order and ignore blank blocks and interleaved text", () => {
  const html = renderStream([
    { type: "thinking", thinking: "Earlier check" },
    { type: "text", text: "Answer fragment" },
    { type: "thinking", thinking: "   " },
    { type: "thinking", thinking: "Latest check" },
  ]);
  assert.equal(html.match(/data-thinking=""/g)?.length, 2);
  assert.match(html, /Earlier check[\s\S]*Latest check/);
  assert.doesNotMatch(html, /Answer fragment/);
});

test("no turns shows the empty state", () => {
  const html = render([], null);
  assert.match(html, /data-steps-pane=""/);
  assert.match(html, /No steps to show/);
  assert.doesNotMatch(html, /data-steps-content/);
});
