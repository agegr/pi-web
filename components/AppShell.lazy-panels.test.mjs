import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const LAZY_PANELS = [
  "FileViewer",
  "SettingsPanel",
  "ProjectTrustDialog",
  "SystemPromptPanel",
  "ToolDefinitionsPanel",
  "DebugPanel",
  "TerminalPanel",
];

test("AppShell dynamically loads default-closed heavy panels without static value imports", async () => {
  const shellSource = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

  assert.match(shellSource, /import dynamic from "next\/dynamic";/);

  for (const name of LAZY_PANELS) {
    const dynamicDecl = new RegExp(
      `const ${name} = dynamic\\(\\(\\) => import\\("\\./${name}"\\)\\.then\\(\\(mod\\) => mod\\.${name}\\), \\{ ssr: false \\}\\);`,
    );
    assert.match(shellSource, dynamicDecl, `${name} should be loaded via next/dynamic with ssr: false`);

    const staticValueImport = new RegExp(
      `^import\\s+(?!type\\b)[^;]*?from\\s+["']\\./${name}["'];`,
      "m",
    );
    assert.doesNotMatch(
      shellSource,
      staticValueImport,
      `${name} must not have a static value import in AppShell.tsx`,
    );
  }
});

test("extracted lightweight helpers avoid pulling heavy panels and preserve backward-compatible re-exports", async () => {
  const [iconSource, boundarySource, settingsSource, debugSource] = await Promise.all([
    readFile(new URL("./SettingsSectionIcon.tsx", import.meta.url), "utf8"),
    readFile(new URL("./DebugPanelBoundary.tsx", import.meta.url), "utf8"),
    readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8"),
    readFile(new URL("./DebugPanel.tsx", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(iconSource, /["']\.\/SettingsPanel["']/);
  assert.doesNotMatch(boundarySource, /["']\.\/DebugPanel["']/);

  assert.match(settingsSource, /export\s*\{\s*SettingsSectionIcon\s*\}/);
  assert.match(debugSource, /export\s*\{\s*DebugPanelBoundary\s*\}\s*from\s*["']\.\/DebugPanelBoundary["']/);
});
