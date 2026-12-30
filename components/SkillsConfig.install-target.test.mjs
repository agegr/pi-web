import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { createElement: h } = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { AddSkillPanel, skillInstallLocation } = await jiti.import("./SkillsConfig.tsx");
const { interpolateMessage } = await jiti.import("@/lib/i18n/format.ts");
const { enMessages } = await jiti.import("@/lib/i18n/messages/en.ts");

const t = (key, params) => interpolateMessage(enMessages[key], params);

function checkSharedHint(text, path) {
  assert.ok(text.includes(path), text);
  assert.match(text, /shared with other agents/);
  assert.match(text, /depends on the skills CLI version/);
}

test("Add skill shows the qualified shared global location alongside the scope switch", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(AddSkillPanel, {
    cwd: "/work/app", installedPackages: { global: new Set(), project: new Set() },
    projectResourcesLoaded: true, onInstalled() {},
  }))).replace(/<wbr\s*\/?\s*>/g, "");
  assert.match(html, /aria-label="Save to"/);
  assert.match(html, /aria-pressed="true"[^>]*>global</);
  assert.match(html, /aria-pressed="false"[^>]*>project</);
  checkSharedHint(html, "~/.agents/skills/");
  assert.doesNotMatch(html, /~\/\.pi\/agent\/skills\//);
});

test("the same location formatter qualifies the shared project directory", () => {
  const text = skillInstallLocation("project", "/work/app", t);
  checkSharedHint(text, "/work/app/.agents/skills/");
  assert.doesNotMatch(text, /\/work\/app\/\.pi\/skills\//);
});
