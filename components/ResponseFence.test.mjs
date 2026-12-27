import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { MessageView } = await jiti.import("./MessageView.tsx");
const { MarkdownBody } = await jiti.import("./MarkdownBody.tsx");
const { loadHtmlParser } = await jiti.import("@/lib/markdown");
const { createStreamingStore } = await jiti.import("@/lib/streaming-message");
const { toClientAgentEvent } = await jiti.import("@/lib/agent-event-wire");
await loadHtmlParser();

const props = { title: "Build time (seconds)", labels: ["Compile", "Test"], series: [{ name: "Before", values: [24, 42] }, { name: "After", values: [15, 30] }] };
const chart = { version: 1, type: "chart", props };
const fence = (data) => `\`\`\`pi-ui\n${typeof data === "string" ? data : JSON.stringify(data)}\n\`\`\``;
const answer = (text, provider = "openai") => ({ role: "assistant", provider, model: "test", timestamp: 1000, content: [{ type: "text", text }] });
const render = (component, props) => renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(component, props)));
const show = (message, isStreaming = false) => render(MessageView, { message, isStreaming });
const figure = /<figure class="response-chart"/;

// The question and policy are ordinary Pi resources. The host never injects them.
test("the optional example is discoverable by pi and its example renders as written", async () => {
  const { loadSkillsFromDir, formatSkillsForPrompt } = await import("@earendil-works/pi-coding-agent");
  const dir = fileURLToPath(new URL("../examples/rich-responses/", import.meta.url));
  const { skills, diagnostics } = loadSkillsFromDir({ dir, source: "test" });
  assert.deepEqual(diagnostics, []);
  assert.equal(skills.length, 1);
  assert.match(formatSkillsForPrompt(skills), /rich-responses/);
  const prompt = readFileSync(skills[0].filePath, "utf8");
  const guide = readFileSync(new URL("../docs/rich-responses/README.md", import.meta.url), "utf8");
  const rendered = /(?:<figure class="response-chart"|<div class="response-view response-layout)/;
  for (const example of [prompt, guide]) assert.match(show(answer(example.match(/```pi-ui[^]*?```/)[0])), rendered);
});

test("plain answers, user examples, other readers and raw HTML stay ordinary Markdown", () => {
  for (const text of ["Run **npm test**.", "| Task | Time |\n|---|---|\n| Test | 42 |", "```json\n" + JSON.stringify(chart) + "\n```", "`pi-ui` is a language tag."]) {
    assert.equal(render(MarkdownBody, { children: text, replyBlockKey: "test:1:0" }), render(MarkdownBody, { children: text }));
  }
  assert.doesNotMatch(show({ role: "user", content: fence(chart) }), figure);
  assert.doesNotMatch(render(MarkdownBody, { children: fence(chart) }), figure);
  for (const text of [`<pre><code class="language-pi-ui">${JSON.stringify(chart)}</code></pre>`, "````md\n" + fence(chart) + "\n````", fence(chart).replace("pi-ui", "pi-ui example"), fence(chart).replaceAll(/^/gm, "> ")]) {
    assert.doesNotMatch(show(answer(text)), figure);
  }
});

test("assistant answers preserve prose, reference links and the source on different providers", () => {
  for (const provider of ["anthropic", "openai", "google"]) {
    const source = `**Tests** take longest. [Logs][ref]\n\n${fence(chart)}\n\nAfter tuning, tests take 30 seconds.\n\n[ref]: https://example.org`;
    const message = answer(source, provider);
    const html = show(message);
    assert.match(html, /<strong>Tests<\/strong>.*href="https:\/\/example.org"[^]*<figure[^]*<\/figure>[^]*After tuning/);
    assert.match(html, /aria-pressed="true">Before/);
    assert.match(html, /aria-pressed="false">After/);
    assert.match(html, /width:100%/);
    assert.match(html, /aria-hidden="false">42</);
    assert.equal(message.content[0].text, source);
  }
});

test("every prefix through the SSE projection and store waits for the full closing line", () => {
  const store = createStreamingStore();
  store.dispatch({ type: "snapshot", message: { ...answer(""), content: [] } });
  function send(delta) {
    const wire = toClientAgentEvent({ type: "message_update", assistantMessageEvent: { contentIndex: 0, ...delta, partial: answer("ignore") } });
    store.dispatch({ type: "delta", event: wire.assistantMessageEvent });
  }
  send({ type: "text_start" });
  const body = `**Finding**\n\n${fence(chart)}`;
  for (const delta of body) {
    send({ type: "text_delta", delta });
    assert.doesNotMatch(show(store.getState().streamingMessage, true), figure);
  }
  for (const delta of ["\n", "\nNext", " steps."]) {
    send({ type: "text_delta", delta });
    assert.match(show(store.getState().streamingMessage, true), /<strong>Finding<\/strong>[^]*<figure/);
  }
  send({ type: "text_end", content: body + "\n\nNext steps." });
  assert.match(show(store.getState().streamingMessage), /<\/figure>[^]*Next steps\./);
});

test("mixed, CRLF and tilde fences close correctly, including an abort with valid JSON", () => {
  for (const text of [fence(chart), fence(chart).replaceAll("```", "~~~~").replaceAll("\n", "\r\n")]) {
    assert.match(show(answer(text)), figure);
    assert.match(show(answer(`Result\n${text}\nMore`), true), figure);
    for (const suffix of ["", "``", "```tail", "~~~"]) {
      const message = { ...answer(text.slice(0, text.lastIndexOf("\n") + 1) + suffix), stopReason: "aborted" };
      assert.doesNotMatch(show(message), figure);
      assert.match(show(message), /<pre/);
    }
  }
});

test("the render budget covers the whole text block, including streamed chunks", () => {
  const message = answer((fence(chart) + "\n\n").repeat(5));
  for (const streaming of [false, true]) {
    const html = show(message, streaming);
    assert.equal(html.match(/<figure/g)?.length, 4);
    assert.equal(html.match(/<pre/g)?.length, 1);
  }
});

test("the largest chart is accepted and adding another label or series falls back", () => {
  function data(count, rows) {
    const labels = Array.from({ length: count }, (_, i) => `Week ${i + 1}`);
    const series = Array.from({ length: rows }, (_, i) => ({ name: `Run ${i + 1}`, values: labels.map((_, j) => i + j) }));
    return show(answer(fence({ ...chart, props: { ...props, labels, series } })));
  }
  assert.match(data(24, 4), figure);
  assert.doesNotMatch(data(25, 4), figure);
  assert.doesNotMatch(data(24, 5), figure);
});

test("signed, tiny and all-zero data use a finite common axis", () => {
  for (const values of [[-5, 5], [0, 0], [5e-324, 0]]) {
    const html = show(answer(fence({ ...chart, props: { ...props, series: [{ name: "Change", values }] } })));
    assert.match(html, figure);
    assert.doesNotMatch(html, /NaN|Infinity|aria-pressed/);
    if (values[0] < 0) assert.match(html, /left:0%;width:50%[^]*left:50%;width:50%/);
  }
});

test("bad or over-budget data remains code and cannot turn into markup", () => {
  const bad = ["{", "null", "[]", '{"__proto__":{}}', " ".repeat(8192) + JSON.stringify(chart),
    { ...chart, version: "1" }, { ...chart, version: 2 }, { ...chart, type: "constructor" }, { ...chart, type: "gallery" }, { ...chart, js: "alert(1)" },
    { ...chart, props: null }, JSON.stringify(chart).replace("42", "1e999")];
  for (const patch of [{ title: " " }, { title: "a".repeat(101) }, { title: "a\u202eb" }, { labels: ["one"] }, { labels: ["a", "a"] },
    { series: [] }, { series: [null] }, { series: [props.series[0], props.series[0]] }, { src: "https://bad.invalid" },
    { series: [{ name: "A", values: [1, 2], onClick: "alert(1)" }] }, ...[[1], [1, null], [1, "2"], [0, 1e13]].map((values) => ({ series: [{ name: "A", values }] }))]) {
    bad.push({ ...chart, props: { ...props, ...patch } });
  }
  for (const input of bad) {
    const html = show(answer(fence(input)));
    assert.doesNotMatch(html, figure);
    assert.match(html, /<pre/);
  }
  const html = show(answer(fence({ ...chart, props: { ...props, title: '<img src="https://bad.invalid" onerror="alert(1)">' } })));
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img|<script/);
});
