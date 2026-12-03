import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { buildSubagentPromptPlan, subagentPromptLoaderOptions } = await createJiti(import.meta.url).import("./subagent-prompt.ts");

test("a tool-free subagent uses only its profile as the exact system prompt", () => {
  const plan = buildSubagentPromptPlan({
    profileSystemPrompt: "Review carefully.",
    tools: [],
    task: "Inspect the parser.",
    inheritedParentContext: "Parent context",
  });

  assert.equal(plan.chatOnly, true);
  assert.equal(plan.exactSystemPrompt, "Review carefully.");
  assert.deepEqual(plan.appendSystemPrompt, ["Review carefully."]);
  assert.equal(plan.delegatedTask, "Inspect the parser.\n\nParent context");
});

test("a tool-enabled subagent retains inherited context in its appended system prompt", () => {
  const plan = buildSubagentPromptPlan({
    profileSystemPrompt: "Explore carefully.",
    tools: ["read"],
    task: "Inspect the parser.",
    inheritedParentContext: "Parent context",
  });

  assert.equal(plan.chatOnly, false);
  assert.equal(plan.exactSystemPrompt, undefined);
  assert.deepEqual(plan.appendSystemPrompt, ["Explore carefully.", "Parent context"]);
  assert.equal(plan.delegatedTask, "Inspect the parser.");
});

test("a resource-enabled tool-free subagent keeps the normal system prompt pipeline", () => {
  for (const resources of [
    { loadSkills: true, loadExtensions: false },
    { loadSkills: false, loadExtensions: true },
  ]) {
    const plan = buildSubagentPromptPlan({
      profileSystemPrompt: "Use loaded resources.",
      tools: [],
      ...resources,
      task: "Inspect the parser.",
      inheritedParentContext: "Parent context",
    });

    assert.equal(plan.chatOnly, false);
    assert.equal(plan.exactSystemPrompt, undefined);
    assert.deepEqual(plan.appendSystemPrompt, ["Use loaded resources.", "Parent context"]);
    assert.equal(plan.delegatedTask, "Inspect the parser.");
  }
});

test("replace prompt mode makes the profile body the exact system prompt", () => {
  const plan = buildSubagentPromptPlan({
    profileSystemPrompt: "Only these instructions.",
    tools: ["read"],
    promptMode: "replace",
    task: "Inspect the parser.",
  });
  assert.equal(plan.exactSystemPrompt, "Only these instructions.");
  assert.equal(plan.delegatedTask, "Inspect the parser.");
});

test("prompt loader options discover context files in append mode and suppress them for exact prompts", () => {
  const append = subagentPromptLoaderOptions({
    appendSystemPrompt: ["Explore carefully.", "Parent context"],
  });
  assert.deepEqual(append, {
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: false,
    appendSystemPrompt: ["Explore carefully.", "Parent context"],
  });

  for (const exactSystemPrompt of ["Only these instructions.", ""]) {
    const exact = subagentPromptLoaderOptions({
      appendSystemPrompt: [exactSystemPrompt],
      exactSystemPrompt,
    });
    assert.equal(exact.noPromptTemplates, true);
    assert.equal(exact.noThemes, true);
    assert.equal(exact.noContextFiles, true);
    assert.equal(exact.systemPrompt, " ");
    assert.equal(exact.systemPromptOverride("discovered"), undefined);
    assert.deepEqual(exact.appendSystemPrompt, [exactSystemPrompt]);
  }
});
