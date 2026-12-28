import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: "export default new Proxy({}, { get: (_, key) => String(key) });" };
  },
});

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ModelSelector } = await jiti.import("./ModelSelector.tsx");
const { StatusIcon } = await jiti.import("./AgentSessionPanel.tsx");

test("running spinners stand still under prefers-reduced-motion", () => {
  const modelSwitcher = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ModelSelector, {
    options: [{ provider: "anthropic", modelId: "claude", name: "Claude" }],
    value: { provider: "anthropic", modelId: "claude" },
    busy: true,
  })));
  assert.match(modelSwitcher, /class="animate-spin motion-reduce:animate-none"/);
  const agentSpinner = renderToStaticMarkup(React.createElement(StatusIcon, { status: "running" }));
  assert.match(agentSpinner, /class="animate-spin motion-reduce:animate-none"/);
});

test("every endless animation in a component names what it does under reduced motion", async () => {
  let found = 0;
  for (const name of await readdir(new URL("./", import.meta.url))) {
    if (!name.endsWith(".tsx")) continue;
    const source = await readFile(new URL(name, import.meta.url), "utf8");
    for (const [line] of source.matchAll(/^.*(?:animate-spin|animate-\[[^\]]*infinite).*$/gm)) {
      found += 1;
      assert.match(line, /motion-reduce:(?:animate-none|hidden)/, `${name}: ${line.trim()}`);
    }
    // An inline style beats the utility, so it could not be stopped.
    assert.doesNotMatch(source, /animation: "[^"]*infinite/, `${name} animates endlessly in an inline style`);
  }
  assert.ok(found >= 9, `expected the known spinners, pulses and ripples, saw ${found}`);
});

test("CSS guards stop the terminal cursor blink and the settings save motion", async () => {
  const globals = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const settings = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");
  assert.match(globals, /@media \(prefers-reduced-motion: reduce\) \{\s*\/\*[\s\S]*?\*\/\s*\.terminal-xterm \.xterm \.xterm-cursor-blink \{\s*animation: none !important;/);
  assert.match(settings, /@media \(prefers-reduced-motion: reduce\) \{\s*\.config-button-primary\.is-success,\s*\.config-button-success-icon \{\s*animation: none;/);
});
