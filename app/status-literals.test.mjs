import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Status text must use --danger / --warning / --success (readable on every theme, see
// status-color-contrast.test.mjs). These literals read below 4.5:1 on the light themes.
const LITERAL = /#(?:ef4444|f87171|4ade80|16a34a|d97706|ca8a04|dc2626|f59e0b)\b/i;
const FILES = [
  "AgentSessionPanel", "AppShell", "ChatInput", "FileExplorer", "MessageView",
  "ModelsConfig", "PluginsConfig", "SkillsConfig", "TranscriptNotices",
];
// Dots, fills and backgrounds are not text.
const NOT_TEXT = /background|stroke|fill|border|bg-\[|^\s*max:/i;

for (const name of FILES) {
  test(`${name}: no literal status color as text`, () => {
    const lines = readFileSync(new URL(`../components/${name}.tsx`, import.meta.url), "utf8").split("\n");
    const bad = lines.map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => LITERAL.test(line) && !NOT_TEXT.test(line));
    assert.deepEqual(bad.map(({ n, line }) => `${n}: ${line.trim().slice(0, 100)}`), []);
  });
}
