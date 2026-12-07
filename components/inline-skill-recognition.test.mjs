import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { MarkdownBody } = await jiti.import("./MarkdownBody.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { inlineSkillPrompt } = await jiti.import("../lib/inline-skill-prompt.ts");
const { INLINE_SKILL_SOURCE } = await jiti.import("../lib/slash-display.ts");

function render(message) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(MarkdownBody, { keepLineBreaks: true, showSkillMentions: true }, message)));
}

test("Markdown examples neither dispatch nor render as inline skill mentions", () => {
  for (const example of [
    "| Example |\n| --- |\n| /skill:demo |",
    "Try ~~example /skill:demo text~~",
    "Try $x /skill:demo y$",
    "Try \\( x /skill:demo y \\)",
    "> example /skill:demo",
    "- example /skill:demo",
    "# example /skill:demo",
    "Try ` /skill:demo `",
    "```text\nuse /skill:demo\n```",
    "Try [ /skill:demo ](example.md)",
    "Try **use /skill:demo here**",
    "Try \\/skill:demo and &#47;skill:demo",
    "<pre> use /skill:demo here </pre>",
    "Try /skill:demo/example",
  ]) {
    assert.equal(inlineSkillPrompt(example, () => true), example);
    assert.doesNotMatch(render(example), /class="skill-mention"/, example);
  }
});

test("only top-level prose dispatches and gets a skill component", () => {
  const message = "> use /skill:quoted\n\n测试 &amp; /skill:first\r\nthen /skill:second-name  ";
  assert.equal(inlineSkillPrompt(message, name => name === "second-name"), `/skill:second-name ${INLINE_SKILL_SOURCE}${message}`);
  const html = render(message);
  assert.deepEqual([...html.matchAll(/class="skill-mention" title="\/skill:([^"]+)"/g)].map(match => match[1]), ["first", "second-name"]);
  assert.match(html, /use \/skill:quoted/);
  assert.doesNotMatch(render("[manual](#)"), /class="skill-mention"/);
});
