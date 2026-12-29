import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { EntryLabelMark } = await jiti.import("./EntryLabel.tsx");
const chatWindow = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");

const render = (props) => renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(EntryLabelMark, props)));

test("a message's labels sit above it, on its side, in the theme's accent", () => {
  const html = render({ labels: ["start", "again"], align: "end" });
  assert.match(html, /justify-content:flex-end/);
  assert.match(html, /title="Label: start"/);
  assert.match(html, /title="Label: again"/);
  assert.match(html, /color:var\(--accent\)/);
  assert.match(render({ labels: ["answer"], align: "start" }), /justify-content:flex-start/);
});

// Where the transcript puts them: components/TranscriptRows.test.mjs.
test("both minimaps are given the labels", () => {
  assert.equal((chatWindow.match(/messageLabels=\{displayMessageLabels\}/g) ?? []).length, 2);
});
