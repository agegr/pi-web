import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createJiti } from "jiti";

const source = await readFile(new URL("./AgentsConfig.tsx", import.meta.url), "utf8");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { editableProfile, profileModelBase } = await jiti.import("./agents-config-helpers.ts");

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

test("a refused sub-agent limit goes back to the one in effect, and an unchanged one is not saved", () => {
  const start = source.indexOf("const updateMaxConcurrent");
  const block = source.slice(start, source.indexOf("\n  };", start));
  const unchanged = block.indexOf("if (value === savedMaxConcurrent) return;");
  assert.ok(unchanged > 0 && unchanged < block.indexOf("fetch("));
  assert.match(block, /catch \(cause\) \{[^}]*setMaxConcurrent\(savedMaxConcurrent\);/);
  // Both answers that give the limit in effect are kept: the first read's and a save's.
  assert.equal(source.match(/setSavedMaxConcurrent\(data\.maxConcurrent\);/g)?.length, 2);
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

test("an untrusted project's profiles neither mark active ones overridden nor open by default", () => {
  assert.match(source, /const projectTrusted = trust \? trust\.trusted : projectResourcesLoaded;/);
  assert.match(source, /isSubagentProfileOverridden\(profile, profiles, \{ projectTrusted \}\)/);
  const start = source.indexOf("const loadProfiles = useCallback");
  const block = source.slice(start, source.indexOf("  }, [cwd]);", start));
  assert.match(block, /const loadedTrusted = data\.projectResourcesLoaded \?\? true;/);
  assert.match(block, /setProjectResourcesLoaded\(loadedTrusted\);/);
  assert.match(block, /\(loadedTrusted \? next\.find\(\(profile\) => profile\.scope === "project"\) : undefined\)/);
  assert.match(block, /\(loadedTrusted \? undefined : next\.find\(\(profile\) => profile\.scope === "builtin"\)\)/);
});
