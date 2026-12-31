import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { loadHtmlParser, loadKatex, markdownRehypePlugins, markdownRemarkPlugins, normalizeDisplayMath, rehypeMath, rehypeRawHtml } = await jiti.import("./markdown.ts");

function render(markdown, onLoaded) {
  const rehypePlugins = markdownRehypePlugins.map((plugin) => plugin === rehypeMath || plugin === rehypeRawHtml ? [plugin, { onLoaded }] : plugin);
  return renderToStaticMarkup(React.createElement(ReactMarkdown, { remarkPlugins: markdownRemarkPlugins, rehypePlugins }, normalizeDisplayMath(markdown)));
}

test("a formula shows its LaTeX until KaTeX has loaded, and Markdown without one never asks for it", async () => {
  const formulas = "Energy $E = mc^2$ is\n\n$$\n\\frac{a}{b} < c\n$$\n\n```math\na^2\n```";
  let asked = 0;
  assert.match(render("It costs $5 or $10.\n\n```sh\necho $PATH $HOME\n```", () => { asked += 1; }), /echo \$PATH \$HOME/);

  let before = "";
  await new Promise((resolve) => { before = render(formulas, resolve); });
  assert.equal(asked, 0);
  assert.doesNotMatch(before, /katex|language-math/);
  assert.match(before, /Energy <span dir="ltr">E = mc\^2<\/span> is/);
  assert.match(before, /<div class="markdown-math-display" data-math-source="[^"]*"><span dir="ltr">\\frac\{a\}\{b\} &lt; c<\/span><\/div>/);

  const after = render(formulas, () => assert.fail("already loaded"));
  assert.equal((after.match(/class="katex"/g) ?? []).length, 3);
  assert.equal((after.match(/class="katex-display"/g) ?? []).length, 2);
  await loadKatex();
});

test("HTML shows as written until its parser has loaded, and Markdown without any never asks for it", async () => {
  const html = "One<br>two <b onclick=\"x()\">bold</b>\n\n<details><summary>More</summary>\n\nInside\n\n</details>\n\n<script>alert(1)</script>";
  let asked = 0;
  assert.match(render("**a** `<br>` &lt;b&gt; 1 < 2\n\n| a |\n|---|\n| b |\n\n```html\n<p>x</p>\n```", () => { asked += 1; }), /<strong>a<\/strong>/);

  let before = "";
  await new Promise((resolve) => { before = render(html, resolve); });
  assert.equal(asked, 0);
  assert.match(before, /One&lt;br&gt;two &lt;b onclick=&quot;x\(\)&quot;&gt;bold&lt;\/b&gt;/);
  assert.doesNotMatch(before, /<(br|b|details|script)\b/);

  const after = render(html, () => assert.fail("already loaded"));
  assert.match(after, /One<br\/>two <b>bold<\/b>/);
  assert.match(after, /<details><summary>More<\/summary>\s*<p>Inside<\/p>\s*<\/details>/);
  assert.doesNotMatch(after, /script|alert/);
  await loadHtmlParser();
});
