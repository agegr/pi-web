import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  try {
    const { createJiti } = await import("jiti");
    return createJiti(import.meta.url).import("./model-onboarding.ts");
  } catch {
    return import("./model-onboarding.ts");
  }
}

const { ONBOARDING_PROVIDER_IDS, onboardingProviders, showsModelOnboarding, showsProjectPlaceholder } = await loadSubject();

test("lists the providers in order with the ways each signs in", () => {
  const providers = onboardingProviders({
    oauthProviders: [{ id: "openai" }, { id: "github-copilot" }, { id: "openrouter" }],
    apiKeyProviders: [{ id: "deepseek" }, { id: "openai" }, { id: "openrouter" }, { id: "anthropic" }],
    providerNames: { openai: "OpenAI", openrouter: "OpenRouter" },
  });
  assert.deepEqual(providers, [
    { id: "openrouter", name: "OpenRouter", oauth: true, apiKey: true },
    { id: "openai", name: "OpenAI", oauth: true, apiKey: true },
    // No runtime name: the id stands in, as elsewhere in the Models panel.
    { id: "deepseek", name: "deepseek", oauth: false, apiKey: true },
  ]);
  assert.deepEqual(onboardingProviders({}), []);
});

test("every listed provider is one pi registers", async () => {
  const { getBuiltinProviders } = await import(
    new URL("../node_modules/@earendil-works/pi-ai/dist/providers/all.js", import.meta.url).href
  );
  const builtin = new Set(getBuiltinProviders());
  for (const id of ONBOARDING_PROVIDER_IDS) assert.ok(builtin.has(id), `${id} is not a pi provider`);
});

test("shows only once an empty list has loaded without an error of its own", () => {
  const empty = { modelsListed: true, modelCount: 0, modelError: null, missingCwd: null };
  assert.equal(showsModelOnboarding(empty), true);
  assert.equal(showsModelOnboarding({ ...empty, modelsListed: false }), false);
  assert.equal(showsModelOnboarding({ ...empty, modelCount: 1 }), false);
  assert.equal(showsModelOnboarding({ ...empty, modelError: "models.json: bad" }), false);
  assert.equal(showsModelOnboarding({ ...empty, missingCwd: "/gone" }), false);
});

test("before the list answers, the providers show only when none were seen last", () => {
  const loading = { modelsListed: false, modelCount: 0, modelError: null, missingCwd: null };
  assert.equal(showsModelOnboarding(loading), false);
  assert.equal(showsModelOnboarding({ ...loading, expectsNone: false }), false);
  assert.equal(showsModelOnboarding({ ...loading, expectsNone: true }), true);
  // The list's answer wins over the guess.
  assert.equal(showsModelOnboarding({ ...loading, modelsListed: true, modelCount: 2, expectsNone: true }), false);
  // A failed load leaves the list unanswered but names its cause: its banner shows, not the guess.
  assert.equal(showsModelOnboarding({ ...loading, modelError: "HTTP 500", expectsNone: true }), false);
  assert.equal(showsModelOnboarding({ ...loading, missingCwd: "/gone", expectsNone: true }), false);
});

test("holds the Get started placeholder until the initial session catalog settles", () => {
  const ready = {
    initialSessionRestored: true,
    showChat: false,
    catalogLoaded: true,
    activeCwd: null,
    requestedCwd: null,
    hasRecentProjects: false,
  };
  assert.equal(showsProjectPlaceholder(ready), true);
  // Before the initial /api/sessions fetch settles, do not flash onboarding cards.
  assert.equal(showsProjectPlaceholder({ ...ready, catalogLoaded: false }), false);
  // Once the catalog lands with existing projects, wait for the sidebar's auto-selected cwd.
  assert.equal(showsProjectPlaceholder({ ...ready, hasRecentProjects: true }), false);
  // Restoring a URL session or already showing a chat hides the placeholder.
  assert.equal(showsProjectPlaceholder({ ...ready, initialSessionRestored: false }), false);
  assert.equal(showsProjectPlaceholder({ ...ready, showChat: true }), false);
});
