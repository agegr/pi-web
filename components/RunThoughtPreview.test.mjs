import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { createStreamingStore } = await jiti.import("@/lib/streaming-message.ts");
const { RunThoughtPreview } = await jiti.import("./RunThoughtPreview.tsx");

const storeWith = (message) => {
  const store = createStreamingStore();
  if (message) store.dispatch({ type: "snapshot", message });
  return store;
};
const render = (store, committedThought) => renderToStaticMarkup(
  React.createElement(RunThoughtPreview, { store, committedThought }),
);
const assistant = (content) => ({ role: "assistant", content });

test("with nothing streaming the newest committed thought shows under the line", () => {
  const html = render(storeWith(null), "Committed thought");
  assert.match(html, /data-run-thought=""/);
  assert.match(html, /class="run-thought-scroll"/, "its scrollbar is hidden by the class");
  assert.match(html, />Committed thought</);
});

test("a streaming thought wins over the committed one while it is written", () => {
  const html = render(storeWith(assistant([{ type: "thinking", thinking: "Streaming thought" }])), "Committed thought");
  assert.match(html, />Streaming thought</);
  assert.doesNotMatch(html, /Committed thought/);
});

test("once the streaming answer has words the preview goes away for the streaming reply", () => {
  const html = render(storeWith(assistant([
    { type: "thinking", thinking: "Streaming thought" },
    { type: "text", text: "The answer begins" },
  ])), "Committed thought");
  assert.equal(html, "");
});

test("nothing to show renders nothing", () => {
  assert.equal(render(storeWith(null)), "");
  assert.equal(render(storeWith(assistant([{ type: "toolCall", toolCallId: "t", toolName: "bash", input: {} }]))), "");
});

test("terminal escapes in a thought are dropped from the preview", () => {
  const html = render(storeWith(null), "\u001b[2mThinking\u001b[0m plainly");
  assert.match(html, />Thinking plainly</);
  assert.doesNotMatch(html, /\u001b/);
});
