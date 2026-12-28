import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
const { prefersReducedMotion } = await jiti.import("@/lib/reduced-motion.ts");
const { ModelSelector } = await jiti.import("./ModelSelector.tsx");
const { StatusIcon } = await jiti.import("./AgentSessionPanel.tsx");

test("prefersReducedMotion reads the system query, and is false without a browser", () => {
  assert.equal(prefersReducedMotion(), false, "the server's render");
  globalThis.window = { matchMedia: (query) => ({ matches: query === "(prefers-reduced-motion: reduce)" }) };
  assert.equal(prefersReducedMotion(), true);
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  assert.equal(prefersReducedMotion(), false);
  globalThis.window = { matchMedia: () => { throw new Error("blocked"); } };
  assert.equal(prefersReducedMotion(), false);
  delete globalThis.window;
});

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

test("every perpetual spinner, pulse and ripple carries motion-reduce:animate-none", async () => {
  const names = ["AgentSessionPanel.tsx", "AppShell.tsx", "ChatWindow.tsx", "FileExplorer.tsx", "ModelSelector.tsx", "ProviderUsageSummary.tsx"];
  let found = 0;
  for (const name of names) {
    const source = await readFile(new URL(`./${name}`, import.meta.url), "utf8");
    for (const [line] of source.matchAll(/^.*(?:animate-spin|animate-\[(?:pulse_1\.5s_infinite|drop-ripple_2\.4s_ease-out_infinite_backwards)).*$/gm)) {
      found += 1;
      assert.match(line, /motion-reduce:animate-none/, `${name}: ${line.trim()}`);
    }
    assert.doesNotMatch(source, /animation: "spin 0\.8s linear infinite"/, `${name} uses inline spin`);
  }
  assert.ok(found >= 6, `expected the known spinners, pulses and ripples, saw ${found}`);
});

test("CSS guards stop the terminal cursor blink and the settings save motion", async () => {
  const globals = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const settings = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");
  assert.match(globals, /@media \(prefers-reduced-motion: reduce\) \{\s*\/\*[^*]*\*\/\s*\.terminal-xterm \.xterm \.xterm-cursor-blink \{\s*animation: none !important;/);
  assert.match(settings, /@media \(prefers-reduced-motion: reduce\) \{\s*\.config-button-primary\.is-success,\s*\.config-button-success-icon \{\s*animation: none;/);
});

test("the terminal opens with cursorBlink off when the system asks for less motion", async () => {
  const source = await readFile(new URL("./TerminalPanel.tsx", import.meta.url), "utf8");
  assert.match(source, /cursorBlink: !prefersReducedMotion\(\),/);
  assert.match(source, /matchMedia\("\(prefers-reduced-motion: reduce\)"\)/);
});
