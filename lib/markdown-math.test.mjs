import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { loadKatex, markdownRehypePlugins, markdownRemarkPlugins, normalizeDisplayMath, rehypeMath } from "./markdown.ts";

function render(markdown, onLoaded) {
  const rehypePlugins = markdownRehypePlugins.map((plugin) => plugin === rehypeMath ? [rehypeMath, { onLoaded }] : plugin);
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
