import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  try {
    const { createJiti } = await import("jiti");
    return createJiti(import.meta.url).import("./provider-listing.ts");
  } catch {
    return import("./provider-listing.ts");
  }
}

const { buildApiKeyProviderList, buildOAuthProviderList, isEnvironmentVariableLabel } = await loadSubject();

const provider = (overrides) => ({
  id: "anthropic",
  name: "Anthropic",
  hasApiKeyLogin: true,
  hasOAuth: true,
  oauthName: "Anthropic (Claude Pro/Max)",
  status: { configured: false },
  modelCount: 12,
  ...overrides,
});

test("lists an API-key-configured dual-auth provider in the API-key list (#309)", () => {
  const providers = [provider({ status: { configured: true, source: "stored" }, credentialType: "api_key" })];

  const apiKey = buildApiKeyProviderList(providers);
  assert.deepEqual(apiKey, [{
    id: "anthropic",
    displayName: "Anthropic",
    configured: true,
    source: "stored",
    modelCount: 12,
    supportsOAuth: true,
  }]);

  // …and only as a not-logged-in entry in the OAuth list, so it renders once.
  const oauth = buildOAuthProviderList(providers);
  assert.equal(oauth.length, 1);
  assert.equal(oauth[0].loggedIn, false);
  assert.equal(oauth[0].name, "Anthropic (Claude Pro/Max)");
  assert.equal(oauth[0].supportsApiKey, true);
});

test("an OAuth-authenticated provider counts as configured only in the OAuth list", () => {
  const providers = [provider({ status: { configured: true, source: "stored" }, credentialType: "oauth" })];

  assert.deepEqual(buildApiKeyProviderList(providers).map((p) => [p.id, p.configured, p.source]), [
    ["anthropic", false, undefined],
  ]);
  assert.deepEqual(buildOAuthProviderList(providers).map((p) => [p.id, p.loggedIn]), [["anthropic", true]]);
});

test("switching auth method moves the provider between lists in both directions", () => {
  // API key → OAuth: the API-key row goes inactive as the OAuth row lights up.
  const afterOAuthLogin = [provider({ status: { configured: true, source: "stored" }, credentialType: "oauth" })];
  assert.equal(buildApiKeyProviderList(afterOAuthLogin)[0].configured, false);
  assert.equal(buildOAuthProviderList(afterOAuthLogin)[0].loggedIn, true);

  // OAuth → API key: and back again.
  const afterKeySaved = [provider({ status: { configured: true, source: "stored" }, credentialType: "api_key" })];
  assert.equal(buildApiKeyProviderList(afterKeySaved)[0].configured, true);
  assert.equal(buildOAuthProviderList(afterKeySaved)[0].loggedIn, false);
});

test("environment-provided keys are reported as configured", () => {
  const providers = [provider({ id: "openai", name: "OpenAI", hasOAuth: false, oauthName: undefined, status: { configured: true, source: "environment" } })];

  const apiKey = buildApiKeyProviderList(providers);
  assert.equal(apiKey[0].configured, true);
  assert.equal(apiKey[0].source, "environment");
  assert.equal(apiKey[0].supportsOAuth, false);
  assert.deepEqual(buildOAuthProviderList(providers), []);
});

test("an environment key names its variable, a stored one does not (#2315)", () => {
  const label = (overrides) => buildApiKeyProviderList([provider(overrides)])[0].sourceLabel;

  assert.equal(label({ status: { configured: true, source: "environment", label: "OPENAI_API_KEY" } }), "OPENAI_API_KEY");
  assert.equal(label({ status: { configured: true, source: "stored", label: "ignored" }, credentialType: "api_key" }), undefined);
  // Signed in with OAuth while the variable is set: the OAuth list has it.
  assert.equal(label({ status: { configured: true, source: "stored" }, credentialType: "oauth" }), undefined);
});

test("only variable names read as environment variables", () => {
  assert.equal(isEnvironmentVariableLabel("OPENAI_API_KEY"), true);
  assert.equal(isEnvironmentVariableLabel("MY_HOST, MY_KEY"), true);
  assert.equal(isEnvironmentVariableLabel("AWS access keys"), false);
  assert.equal(isEnvironmentVariableLabel("gcloud application default credentials"), false);
});

test("custom models.json providers stay out of the API-key list", () => {
  const providers = [
    provider({ id: "acme-gateway", name: "acme-gateway", hasOAuth: false, oauthName: undefined, status: { configured: true, source: "models_json_key" } }),
    provider({ id: "acme-cmd", name: "acme-cmd", hasOAuth: false, oauthName: undefined, status: { configured: true, source: "models_json_command" } }),
  ];

  assert.deepEqual(buildApiKeyProviderList(providers), []);
});

test("a models.json provider whose key names a variable is not listed twice", () => {
  const listed = (overrides) => buildApiKeyProviderList([provider({ id: "acme-env", hasOAuth: false, hasModelsJsonKey: true, ...overrides })]).length;

  assert.equal(listed({ status: { configured: true, source: "environment", label: "ACME_KEY" } }), 0);
  assert.equal(listed({ status: { configured: false } }), 0);
  // A key saved in auth.json wins over the entry's, and is removed here.
  assert.equal(listed({ status: { configured: true, source: "stored" }, credentialType: "api_key" }), 1);
});

test("providers without an API-key login method are excluded", () => {
  const providers = [provider({ id: "subscription-only", name: "Subscription Only", hasApiKeyLogin: false, oauthName: undefined })];

  assert.deepEqual(buildApiKeyProviderList(providers), []);
  assert.deepEqual(buildOAuthProviderList(providers).map((p) => p.name), ["Subscription Only"]);
});

test("keeps friendlier OAuth labels and falls back to the provider name", () => {
  const providers = [
    // openai-codex is OAuth-only in the pinned SDK — the label map still covers it.
    provider({ id: "openai-codex", name: "OpenAI Codex", hasApiKeyLogin: false, oauthName: "Sign in with ChatGPT" }),
    provider({ id: "github-copilot", name: "GitHub Copilot Provider", oauthName: "Copilot" }),
    provider({ id: "xai", name: "xAI", oauthName: undefined }),
  ];

  assert.deepEqual(buildOAuthProviderList(providers).map((p) => p.name), [
    "ChatGPT Plus/Pro (legacy)",
    "GitHub Copilot",
    "xAI",
  ]);
});

test("duplicate provider ids are collapsed", () => {
  const providers = [provider({}), provider({ status: { configured: true, source: "stored" }, credentialType: "api_key" })];

  assert.deepEqual(buildApiKeyProviderList(providers).map((p) => [p.id, p.configured]), [["anthropic", false]]);
  assert.equal(buildOAuthProviderList(providers).length, 1);
});

test("a stored API key that does not resolve is flagged, not configured (pi #12164)", () => {
  const providers = [provider({ id: "deepseek", name: "DeepSeek", hasOAuth: false, oauthName: undefined, status: { configured: false, source: "stored" }, credentialType: "api_key" })];

  assert.deepEqual(buildApiKeyProviderList(providers), [{
    id: "deepseek",
    displayName: "DeepSeek",
    configured: false,
    unresolved: true,
    modelCount: 12,
    supportsOAuth: false,
  }]);
});

test("only an unresolved stored API key is flagged", () => {
  const flagged = (overrides) => buildApiKeyProviderList([provider(overrides)])[0].unresolved;

  // A dual-auth provider's unresolved key stays in the API-key list; the OAuth row is not signed in.
  const dualAuth = [provider({ status: { configured: false, source: "stored" }, credentialType: "api_key" })];
  assert.equal(buildApiKeyProviderList(dualAuth)[0].unresolved, true);
  assert.equal(buildOAuthProviderList(dualAuth)[0].loggedIn, false);

  assert.equal(flagged({ status: { configured: true, source: "stored" }, credentialType: "api_key" }), undefined);
  assert.equal(flagged({ status: { configured: false } }), undefined);
  // An OAuth credential belongs to the OAuth list.
  assert.equal(flagged({ status: { configured: false, source: "stored" }, credentialType: "oauth" }), undefined);
});
