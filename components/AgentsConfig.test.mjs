import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createJiti } from "jiti";

const source = await readFile(new URL("./AgentsConfig.tsx", import.meta.url), "utf8");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  editableProfile,
  extensionGranted,
  extensionSelectorName,
  extensionToolGranted,
  extensionToolOptions,
  pluginExtensionOptions,
  profileModelBase,
  toggleExtensionGrant,
  toggleExtensionTool,
  unrepresentedExtensionSelectors,
} = await jiti.import("./agents-config-helpers.ts");

test("a dirty draft is confirmed before another profile replaces it", () => {
  // The list's profile is the saved baseline, so every draft discard path asks first.
  for (const start of ["const selectProfile", "const beginCreate", "const beginDuplicate"]) {
    const block = source.slice(source.indexOf(start), source.indexOf("\n  };", source.indexOf(start)));
    assert.match(block, /if \([^\n]*!confirmDiscardDraft\(\)\) return;/, start);
  }
  assert.match(source, /window\.confirm\(t\("settings\.discardChanges"\)\)/);
  assert.match(source, /onDirtyChange\?\.\(dirty\)/);
  // A tool switched off and on again goes last; the allow-list is the same.
  assert.match(source, /!sameSettingsDraft\(withSortedTools\(draft\), withSortedTools\(savedDraft\)\)/);
});

test("editor draft preserves named and empty selections independently of activation", () => {
  for (const skills of [["review", "audit"], []]) {
    const draft = editableProfile({ name: "reviewer", tools: [], loadSkills: false, skills });
    assert.equal(draft.loadSkills, false);
    assert.deepEqual(Array.from(draft.skills ?? ["LOST"]), skills);
    draft.skills.push("new");
    assert.notEqual(draft.skills.length, skills.length);
  }
  for (const extensions of [["codegraph"], []]) {
    const draft = editableProfile({ name: "reviewer", tools: [], loadExtensions: true, extensions });
    assert.deepEqual(Array.from(draft.extensions ?? ["LOST"]), extensions);
  }
});

test("draft backfills MCP as off and keeps an explicit choice", () => {
  assert.equal(editableProfile({ name: "legacy", tools: [], loadSkills: false, loadExtensions: false }).mcp, "off");
  for (const mcp of ["on", "off"]) {
    assert.equal(editableProfile({ name: "reviewer", tools: [], loadSkills: false, loadExtensions: false, mcp }).mcp, mcp);
  }
});

test("draft backfills code mode for legacy profiles and keeps an explicit choice", () => {
  // Profiles written before the setting existed have no value: code mode stays disabled.
  assert.equal(editableProfile({ name: "legacy", tools: [], loadSkills: false, loadExtensions: false }).codemode, "off");
  // An explicit choice survives the draft, so duplicating a profile keeps it too.
  for (const codemode of ["on", "off", "inherit"]) {
    const draft = editableProfile({ name: "reviewer", tools: [], loadSkills: false, loadExtensions: false, codemode });
    assert.equal(draft.codemode, codemode);
  }
});

test("a profile model's pi :level suffix names its base model; a listed colon id matches whole", () => {
  const base = profileModelBase;
  const listed = new Set(["openai/gpt-5", "ollama/qwen3:8b", "local/tuned:high"]);
  const isListed = (reference) => listed.has(reference);
  assert.equal(base("openai/gpt-5:high", isListed), "openai/gpt-5");
  assert.equal(base("openai/gpt-5", isListed), "openai/gpt-5");
  assert.equal(base("ollama/qwen3:8b", isListed), "ollama/qwen3:8b");
  assert.equal(base("local/tuned:high", isListed), "local/tuned:high");
  assert.equal(base("openai/gpt-5:turbo", isListed), "openai/gpt-5:turbo");
  assert.equal(base("openai/gpt-5:", isListed), "openai/gpt-5:");
});


test("the panel lists skills, extensions and their tools under the names the profile resolves", () => {
  assert.equal(extensionSelectorName({ path: "/a/extensions/codegraph/index.ts", source: "auto", origin: "top-level" }), "codegraph");
  assert.equal(extensionSelectorName({ path: "/a/extensions/web.ts", source: "local", origin: "top-level" }), "web");
  assert.equal(extensionSelectorName({ path: "/a/pkgs/x/extensions/a.ts", source: "npm:@team/adapter@1.2.3", origin: "package" }), "@team/adapter");
  assert.equal(extensionSelectorName({ path: "builtin:mcp", source: "builtin", origin: "builtin" }), undefined);

  const extensions = pluginExtensionOptions({
    packages: [
      { source: "npm:@team/adapter@1.2.3", packageName: "@team/adapter", disabled: false, resources: [{ kind: "extension" }] },
      { source: "npm:skills-only", packageName: "skills-only", disabled: false, resources: [{ kind: "skill" }] },
    ],
    standaloneExtensions: [{ name: "web", path: "/a/extensions/web.ts", enabled: true }],
  });
  assert.deepEqual(Array.from(extensions, (option) => option.name), ["@team/adapter", "web"]);

  const tools = extensionToolOptions([
    { name: "web_search", sourceInfo: { path: "/a/extensions/web.ts", source: "local", origin: "top-level" } },
    { name: "codegraph_status", sourceInfo: { path: "/a/extensions/codegraph/index.ts", source: "auto", origin: "top-level" } },
    { name: "read", sourceInfo: { path: "builtin:read", source: "builtin", origin: "builtin" } },
    { name: "mcp__docs__search", sourceInfo: { path: "/a/x.ts", source: "auto", origin: "top-level" } },
  ]);
  assert.deepEqual(Array.from(tools, (tool) => tool.selector), ["ext:codegraph/codegraph_status", "ext:web/web_search"]);
});

test("tool checkboxes map whole-extension grants and expand them when one tool is turned off", () => {
  const tools = extensionToolOptions([
    { name: "web_search", sourceInfo: { path: "/a/extensions/web.ts", source: "local", origin: "top-level" } },
    { name: "web_fetch", sourceInfo: { path: "/a/extensions/web.ts", source: "local", origin: "top-level" } },
    { name: "other_tool", sourceInfo: { path: "/a/extensions/other.ts", source: "local", origin: "top-level" } },
  ]);
  const webSearch = tools.find((tool) => tool.tool === "web_search");
  const webFetch = tools.find((tool) => tool.tool === "web_fetch");
  assert.equal(extensionToolGranted(["ext:web"], webSearch), true);
  assert.equal(extensionToolGranted(["ext:web/web_fetch"], webSearch), false);
  // Unchecking one tool of `ext:web` keeps the extension's other tools.
  assert.deepEqual(
    toggleExtensionTool(["ext:web"], webSearch, false, tools).sort(),
    ["ext:web/web_fetch"],
  );
  assert.deepEqual(toggleExtensionTool(["ext:web/web_fetch"], webFetch, false, tools), []);
  assert.deepEqual(toggleExtensionTool([], webSearch, true, tools), ["ext:web/web_search"]);
  // Whole-extension checkboxes add and remove their own selector, leaving `ext:*` to its raw row.
  assert.deepEqual(toggleExtensionGrant([], "web", true), ["ext:web"]);
  assert.deepEqual(toggleExtensionGrant(["ext:web", "ext:*"], "web", false), ["ext:*"]);
  assert.equal(extensionGranted(["ext:web"], "web"), true);
  assert.deepEqual(unrepresentedExtensionSelectors(["ext:web", "ext:*", "ext:gone/tool"], tools, ["web"]), ["ext:*", "ext:gone/tool"]);
});

test("editor draft keeps ext: tool selectors and named list selections for the panel", () => {
  const draft = editableProfile({
    name: "reviewer",
    tools: ["read"],
    extensionTools: ["ext:codegraph/query"],
    loadSkills: true,
    skills: [],
    loadExtensions: true,
    extensions: [],
  });
  assert.deepEqual(Array.from(draft.extensionTools), ["ext:codegraph/query"]);
  assert.deepEqual(Array.from(draft.skills), []);
  assert.deepEqual(Array.from(draft.extensions), []);
});
