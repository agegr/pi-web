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

// `skills add --agent pi` writes to the shared `.agents/skills`, not pi's own folder (#2516).
test("Add skill shows the shared folder the skills CLI installs to", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(AddSkillPanel, {
    cwd: "/work/app", installedPackages: { global: new Set(), project: new Set() },
    projectResourcesLoaded: true, onInstalled() {},
  }))).replace(/<wbr\s*\/?\s*>/g, "");
  assert.match(html, /aria-label="Save to"/);
  assert.match(html, /~\/\.agents\/skills\//);
  assert.doesNotMatch(html, /\.pi\/agent\/skills/);
  assert.equal(skillInstallLocation("project", "/work/app"), "/work/app/.agents/skills/");
});
