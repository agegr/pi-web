import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

// Node needs the hook to answer the component's `.module.css` import with class names; Bun
// loads CSS modules itself, and exports no `registerHooks`, so the hook is installed only
// where it exists. Reached through `require` so a runtime without it does not fail the import.
const { registerHooks } = createRequire(import.meta.url)("node:module");
if (typeof registerHooks === "function") {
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
}

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { ChatMinimap, getUserPreview } = await jiti.import("./ChatMinimap.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

test("a preview row shows the message a person sent", () => {
  assert.equal(getUserPreview({ role: "user", content: "  run the tests  " }), "run the tests");
  assert.equal(
    getUserPreview({
      role: "user",
      content: [{ type: "text", text: "first" }, { type: "text", text: "second" }],
    }),
    "first\nsecond",
  );
});

test("the rail renders nothing until the chat scrolls", () => {
  // A smoke check after the preview's rewrite: with no scroll box to measure
  // there is nothing to position, and the minimap stays out of the way.
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatMinimap, {
      messages: [{ role: "user", content: "hello" }],
      getStreamingMessage: () => null,
      scrollContainer: { current: null },
      messageRefs: { current: [] },
      onRevealHistory() {},
      turnsBefore: 0,
      turnAnchors: [true],
    })),
  );

  assert.equal(html, "");
});
