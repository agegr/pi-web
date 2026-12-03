import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { sameModelsConfigDraft, sameSettingsDraft } = await jiti.import("./settings-draft.ts");

test("a draft equals its loaded snapshot whatever order the objects were built in", () => {
  assert.equal(sameSettingsDraft({ name: "reviewer", tools: ["read", "bash"] }, { tools: ["read", "bash"], name: "reviewer" }), true);
  assert.equal(sameSettingsDraft({ name: "reviewer" }, { name: "reviewer", model: undefined }), true);
  assert.equal(sameSettingsDraft({ name: "reviewer" }, { name: "reviewer", model: "" }), false);
  assert.equal(sameSettingsDraft({ enabled: false }, {}), false);
  assert.equal(sameSettingsDraft({ name: "reviewer" }, { name: "auditor" }), false);
});

test("a draft changed back to its original values is not dirty", () => {
  const saved = { name: "reviewer", tools: ["read"], codemode: "off" };
  const edited = { ...saved, name: "auditor", codemode: "on" };
  assert.equal(sameSettingsDraft(edited, saved), false);
  assert.equal(sameSettingsDraft({ ...edited, name: "reviewer", codemode: "off" }, saved), true);
});

test("model list order is part of the draft", () => {
  const saved = { providers: { relay: { models: [{ id: "a" }, { id: "b" }] } } };
  const reordered = { providers: { relay: { models: [{ id: "b" }, { id: "a" }] } } };
  assert.equal(sameModelsConfigDraft(saved, saved), true);
  assert.equal(sameModelsConfigDraft(reordered, saved), false);
});

test("a context window typed as text equals the number Save writes", () => {
  const saved = { providers: { login: { modelOverrides: { model: { contextWindow: 500000 } } } } };
  const typed = { providers: { login: { modelOverrides: { model: { contextWindow: " 500000 " } } } } };
  assert.equal(sameModelsConfigDraft(typed, saved), true);
  // A value Save refuses is not equal to the saved file, so closing prompts.
  const invalid = { providers: { login: { modelOverrides: { model: { contextWindow: "500k" } } } } };
  assert.equal(sameModelsConfigDraft(invalid, saved), false);
});

test("a hand-edited numeric string in the file compares as the value the panel saves", () => {
  const file = { providers: { login: { modelOverrides: { model: { contextWindow: "400000" } } } } };
  const draft = { providers: { login: { modelOverrides: { model: { contextWindow: 400000 } } } } };
  assert.equal(sameModelsConfigDraft(draft, file), true);
});

test("a provider moved to a new key is a change, and reverting its id is not", () => {
  const saved = { providers: { relay: { models: [{ id: "a" }] } } };
  const renamed = { providers: { gateway: { models: [{ id: "a" }] } } };
  assert.equal(sameModelsConfigDraft(renamed, saved), false);
  assert.equal(sameModelsConfigDraft({ providers: { relay: { models: [{ id: "a" }] } } }, saved), true);
});
