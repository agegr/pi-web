import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { texWithDelimiters } = await jiti.import("./math-selection.ts");
const { loadKatex, markdownRehypePlugins, markdownRemarkPlugins, normalizeDisplayMath } = await jiti.import("./markdown.ts");

test("a copied formula is its TeX in the delimiters the chat renders", () => {
  assert.equal(texWithDelimiters("E=mc^2", false), "$E=mc^2$");
  assert.equal(texWithDelimiters("\\frac{1}{2}", true), "$$\n\\frac{1}{2}\n$$");
});

test("a copied formula renders as the same formula again, with the TeX it is copied from", async () => {
  await loadKatex();
  const pasted = `Energy ${texWithDelimiters("E=mc^2", false)} is\n\n${texWithDelimiters("\\frac{a}{b} < c", true)}`;
  const html = renderToStaticMarkup(React.createElement(ReactMarkdown,
    { remarkPlugins: markdownRemarkPlugins, rehypePlugins: markdownRehypePlugins }, normalizeDisplayMath(pasted)));
  const sources = [...html.matchAll(/<annotation encoding="application\/x-tex">([^<]*)<\/annotation>/g)].map((match) => match[1]);
  assert.deepEqual(sources, ["E=mc^2", "\\frac{a}{b} &lt; c"]);
  assert.equal((html.match(/class="katex-display"/g) ?? []).length, 1);
});
