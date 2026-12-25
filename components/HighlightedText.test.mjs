import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { FILE_TEXT_HIGHLIGHT_MAX_LINES, FileText } = await jiti.import("./HighlightedText.tsx");
const { MessageView } = await jiti.import("./MessageView.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { loadPrismLanguage } = await jiti.import("@/lib/prism-languages");
const { setToolCallExpanded } = await jiti.import("@/lib/tool-call-expansion");
await Promise.all(["typescript", "json"].map(loadPrismLanguage));

const COLORED = /<span class="token/;
const CODE = "const a: number = 1;\n\n// <done>\n";
/** The text a reader sees and copies. */
const textOf = (html) => html.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
/** Rendering takes the task's highlight budget, which the next task gets back. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

async function fileText(text, path) {
  await nextTask();
  return renderToStaticMarkup(React.createElement(FileText, { text, path }));
}

async function card(toolName, input, result) {
  await nextTask();
  setToolCallExpanded("call", true);
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "call", toolName, input }] };
  const toolResults = new Map([["call", { role: "toolResult", toolCallId: "call", toolName, isError: false, ...result }]]);
  return renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(MessageView, { message, toolResults })));
}

test("a file's text is colored by its path and stays the same text", async () => {
  const html = await fileText(CODE, "/repo/src/a.ts");
  assert.match(html, COLORED);
  assert.equal(textOf(html), CODE);
});

test("an unknown kind of file and one past the line limit stay plain", async () => {
  assert.doesNotMatch(await fileText("const a = 1;", "/repo/notes.unknown"), COLORED);
  assert.match(await fileText("1;\n".repeat(FILE_TEXT_HIGHLIGHT_MAX_LINES), "/repo/a.ts"), COLORED);
  assert.doesNotMatch(await fileText("1;\n".repeat(FILE_TEXT_HIGHLIGHT_MAX_LINES + 1), "/repo/a.ts"), COLORED);
});

test("a read's result and a written file take their colors, a failed read and other tools none", async () => {
  const content = [{ type: "text", text: CODE }];
  assert.match(await card("read", { path: "a.ts" }, { content }), COLORED);
  assert.match(await card("write", { path: "a.ts", content: CODE }, { content: [{ type: "text", text: "ok" }] }), COLORED);
  assert.doesNotMatch(await card("read", { path: "a.ts" }, { content, isError: true }), COLORED);
  assert.doesNotMatch(await card("bash", { command: "cat a.ts" }, { content }), COLORED);
});
