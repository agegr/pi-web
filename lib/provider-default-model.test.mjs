import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function loadSubject() {
  try {
    const { createJiti } = await import("jiti");
    return createJiti(import.meta.url).import("./provider-default-model.ts");
  } catch {
    return import("./provider-default-model.ts");
  }
}

const {
  PI_DEFAULT_MODEL_PER_PROVIDER,
  providerDefaultModel,
  saveProviderDefaultAfterAuth,
} = await loadSubject();

test("the provider defaults are pi's /login table", async () => {
  // The SDK root does not export it; its model resolver does.
  const { defaultModelPerProvider } = await import(
    new URL("../node_modules/@earendil-works/pi-coding-agent/dist/core/model-resolver.js", import.meta.url).href
  );
  assert.deepEqual({ ...PI_DEFAULT_MODEL_PER_PROVIDER }, defaultModelPerProvider);
});

test("picks the provider's pi default only once it is available", () => {
  const defaultId = PI_DEFAULT_MODEL_PER_PROVIDER.deepseek;
  assert.deepEqual(
    providerDefaultModel("deepseek", [
      { provider: "deepseek", id: "other" },
      { provider: "deepseek", id: defaultId },
    ]),
    { provider: "deepseek", modelId: defaultId },
  );
  // pi selects nothing else: the user picks with /model.
  assert.equal(providerDefaultModel("deepseek", [{ provider: "deepseek", id: "other" }]), null);
  assert.equal(providerDefaultModel("deepseek", [{ provider: "openai", id: defaultId }]), null);
  // A provider without an entry (a models.json or extension provider) gets none.
  assert.equal(providerDefaultModel("my-gateway", [{ provider: "my-gateway", id: "m" }]), null);
});

test("saves the default only when the sign-in gave the first model", async (t) => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-web-provider-default-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(agentDir, { recursive: true, force: true });
  });
  const modelId = PI_DEFAULT_MODEL_PER_PROVIDER.deepseek;
  const runtime = { getProvider: () => ({}), getAvailable: async () => [{ provider: "deepseek", id: modelId }] };
  const settingsPath = join(agentDir, "settings.json");

  assert.equal(await saveProviderDefaultAfterAuth(runtime, "deepseek", true), null);
  await assert.rejects(readFile(settingsPath, "utf8"), { code: "ENOENT" });

  assert.deepEqual(await saveProviderDefaultAfterAuth(runtime, "deepseek", false), { provider: "deepseek", modelId });
  const settings = JSON.parse(await readFile(settingsPath, "utf8"));
  assert.equal(settings.defaultProvider, "deepseek");
  assert.equal(settings.defaultModel, modelId);

  // A failed read leaves the sign-in done and the default alone.
  const failing = { getProvider: () => ({}), getAvailable: async () => { throw new Error("catalog"); } };
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args));
  assert.equal(await saveProviderDefaultAfterAuth(failing, "openai", false), null);
  assert.equal(logged.length, 1);
});

test("saves nothing for a provider that recommends a model per account", async (t) => {
  const agentDir = await mkdtemp(join(tmpdir(), "pi-web-provider-recommended-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(agentDir, { recursive: true, force: true });
  });
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  // pi's own Radius provider, so an upgrade that drops the recommendation shows here.
  assert.equal(typeof runtime.getProvider("radius").getDefaultModelId, "function");
  t.mock.method(runtime, "getAvailable", async () => [{ provider: "radius", id: PI_DEFAULT_MODEL_PER_PROVIDER.radius }]);
  assert.equal(await saveProviderDefaultAfterAuth(runtime, "radius", false), null);
  await assert.rejects(readFile(join(agentDir, "settings.json"), "utf8"), { code: "ENOENT" });
});
