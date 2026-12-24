import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: "export default new Proxy({}, { get: (_, key) => String(key) });",
    };
  },
});

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { AssistantOutline, ChatMinimapTurnsList, countToolCalls, minimapHasRows } = await jiti.import("./ChatMinimap.tsx");
const { MarkdownBody } = await jiti.import("./MarkdownBody.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { loadHtmlParser, loadKatex } = await jiti.import("@/lib/markdown");
await Promise.all([loadKatex(), loadHtmlParser()]);

test("renders math in headings without disabling heading navigation", () => {
  const html = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: String.raw`# Inline $f_{k,t+1}$

## Parentheses \(x^2 + y^2\)`,
      onHeadingClick() {},
    }),
  );

  assert.match(html, /class="katex"/);
  assert.match(html, /data-preview-heading-index="0"/);
  assert.match(html, /data-preview-heading-index="1"/);
  assert.doesNotMatch(html, /disabled=""/);
});

test("an outline heading names its own place among the headings the reply renders", () => {
  const text = (html) => html.replace(/<[^>]*>/g, "");
  for (const markdown of [
    "# One\n\n## Two\n\n#### Deep\n\n### Three",
    "> ## Quoted\n\n## Real one\n\n## Real two",
    "- item\n\n  ## In a list\n\n## Real one",
    "<h2>Raw</h2>\n\n## Real one",
    "text <h3>inline</h3>\n\n## Real one",
    "<!-- <h2>gone</h2> -->\n\n## Real one",
    "```html\n<h2>code</h2>\n```\n\n## Real one",
    "note[^1]\n\n[^1]: ## Footnote\n\n## Real one",
  ]) {
    const outline = renderToStaticMarkup(React.createElement(AssistantOutline, { markdown, onHeadingClick() {} }));
    const reply = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(MarkdownBody, null, markdown)));
    // What a jump counts: useTurnNavigation()'s querySelectorAll("h1, h2, h3").
    const rendered = [...reply.matchAll(/<h([1-3])\b[^>]*>(.*?)<\/h\1>/g)].map((match) => text(match[2]));
    const buttons = [...outline.matchAll(/data-preview-heading-index="(\d+)"[^>]*>(.*?)<\/button>/g)];
    assert.ok(buttons.length > 0, markdown);
    for (const [, index, label] of buttons) assert.equal(rendered[Number(index)], text(label), markdown);
  }
});

test("counts tool calls per assistant reply, including replies that also answer", () => {
  // A reply can both answer and call tools, so counting text-less messages
  // would undercount this turn.
  assert.equal(countToolCalls({
    role: "assistant",
    content: [
      { type: "text", text: "Let me check that file." },
      { type: "toolCall", toolCallId: "1", toolName: "read", input: {} },
      { type: "toolCall", toolCallId: "2", toolName: "grep", input: {} },
    ],
  }), 2);

  assert.equal(countToolCalls({
    role: "assistant",
    content: [{ type: "toolCall", toolCallId: "3", toolName: "bash", input: {} }],
  }), 1);

  assert.equal(countToolCalls({
    role: "assistant",
    content: [{ type: "text", text: "Done." }],
  }), 0);
});

test("counts no tool calls for non-assistant or string-content messages", () => {
  assert.equal(countToolCalls({ role: "user", content: "run the tests" }), 0);
  assert.equal(countToolCalls({ role: "assistant", content: "plain string" }), 0);
  assert.equal(countToolCalls({ role: "assistant" }), 0);
});

test("the shared outline renders headings and first paragraphs as jump buttons", () => {
  const headings = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: "# Heading",
      onAnswerClick() {},
    }),
  );
  assert.match(headings, /class="heading"/);
  assert.match(headings, /data-preview-heading-index="0"/);
  const paragraph = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: "Paragraph text",
      onAnswerClick() {},
    }),
  );
  assert.match(paragraph, /class="paragraph"/);
});

test("a page that starts inside a long turn still offers the earlier turns (#2157)", () => {
  const render = (props) => renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ChatMinimapTurnsList, {
      nodes: [],
      activeIndex: null,
      emptyLabel: "No turns yet",
      onEarlier() {},
      onSelectTurn() {},
      onSelectAssistant() {},
      onSelectHeading() {},
      ...props,
    })));
  for (const touch of [false, true]) {
    const html = render({ turnsBefore: 3, touch });
    assert.match(html, /<button type="button" class="earlier"/);
    assert.doesNotMatch(html, /No turns yet/);
    assert.match(render({ turnsBefore: 0, touch }), /No turns yet/);
  }
});

test("the minimap has rows for loaded turns or turns above the page (#2157)", () => {
  assert.equal(minimapHasRows(0, 0), false);
  assert.equal(minimapHasRows(2, 0), true);
  assert.equal(minimapHasRows(0, 3), true);
});

test("a turn's entry labels show under its prompt, on the desktop preview and the phone list", () => {
  const turn = (text, labels) => ({ userMessage: { role: "user", content: text }, assistantPreviews: [], scrollTop: 0, toolCount: 0, labels });
  for (const touch of [false, true]) {
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(ChatMinimapTurnsList, {
        nodes: [
          { index: 0, topRatio: 0, targetTurn: turn("first prompt", ["start", "result"]) },
          { index: 1, topRatio: 1, targetTurn: turn("second prompt", []) },
        ],
        turnsBefore: 0,
        activeIndex: null,
        touch,
        onEarlier() {},
        onSelectTurn() {},
        onSelectAssistant() {},
        onSelectHeading() {},
      })));
    assert.equal((html.match(/data-turn-label=""/g) ?? []).length, 2);
    assert.ok(html.indexOf("first prompt") < html.indexOf(">start<"));
    assert.ok(html.indexOf(">result<") < html.indexOf("second prompt"));
    assert.match(html, /class="label"[^>]*title="Label: start"/);
  }
});
