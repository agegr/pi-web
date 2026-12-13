import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { ExtensionDialogTitle } = await jiti.import("./ExtensionDialogTitle.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function renderTitle(title) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ExtensionDialogTitle, { title }),
    ),
  );
}

test("renders headings, lists, tables, inline code and fences in a title", () => {
  const html = renderTitle("## Choose **one**\n\n- first\n- second\n\n| Column | Value |\n| --- | --- |\n| A | `code` |\n\n```ts\nconst x = 1;\n```");

  assert.match(html, /<h2[^>]*>Choose <strong>one<\/strong><\/h2>/);
  assert.match(html, /<ul[^>]*>[\s\S]*<li[^>]*>first<\/li>/);
  assert.match(html, /<table[\s\S]*<code class="markdown-inline-code"[^>]*>code<\/code>/);
  assert.match(html, /<pre|<code[^>]*>const x = 1;/);
});

test("keeps every line of a plain-text title, as the TUI shows it", () => {
  assert.match(renderTitle("First line\nSecond line"), /First line<br\/?>Second line/);
  assert.match(renderTitle("目录\n├── src\n└── test"), /目录<br\/?>├── src<br\/?>└── test/);
});

test("sanitizes title Markdown and shows raw HTML as text", () => {
  const html = renderTitle('<img src=x onerror="alert(1)"> [bad](javascript:alert%281%29) <script>alert(1)</script>');

  assert.doesNotMatch(html, /<img|<script|href="javascript:/i);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});
