import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { MessageView } = await jiti.import("./MessageView.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const globals = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

function renderUserMessage() {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(MessageView, {
        message: { role: "user", content: "Hi", timestamp: 1 },
        entryId: "entry",
        onFork: () => {},
        onEditContent: () => {},
      }),
    ),
  );
}

test("a user bubble is a hairline card, not a coloured box", () => {
  const html = renderUserMessage();

  assert.match(html, /background:var\(--user-bg\)/);
  assert.match(html, /border:1px solid var\(--border\)/);
  assert.match(html, /border-radius:10px/);
  assert.match(html, /padding:10px 14px/);
  assert.match(html, /line-height:1\.7/);
  assert.doesNotMatch(html, /rgba\(59, ?130, ?246/);
});

test("a table in a reply is ruled, not boxed or striped", () => {
  const frame = globals.slice(globals.indexOf(".markdown-table-frame {"));

  assert.match(frame, /border: 0;/);
  assert.match(frame, /border-top: 1px solid var\(--border\);/);
  assert.match(frame, /border-bottom: 1px solid var\(--border\);/);
  assert.match(frame, /border-radius: 0;/);
  assert.doesNotMatch(globals, /\.markdown-body th \{[^}]*background: var\(--bg-panel\)/);
  assert.doesNotMatch(globals, /tbody tr:nth-child\(even\) td \{ background: var\(--bg-subtle\)/);
});

test("a quote keeps the left rule and drops the fill", () => {
  const quote = globals.slice(globals.indexOf(".markdown-body blockquote {"));

  assert.match(quote, /border-left: 2px solid var\(--border\);/);
  assert.match(quote, /background: none;/);
});
