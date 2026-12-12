import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { invalidateModelRuntimeWithExtensions } = await jiti.import("../../../../lib/model-runtime.ts");
const { invalidateModelsCache } = await jiti.import("../../../../lib/models-cache.ts");
const { ProjectTrustStore } = await jiti.import("@earendil-works/pi-coding-agent");
const { PUT } = await jiti.import("./route.ts");

async function putDefault(body) {
  return PUT(new Request("http://localhost/api/models/default", {
    method: "PUT",
    headers: { host: "localhost", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
}

test("PUT /api/models/default skips runtime load for thinkingLevel and enforces project trust", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-web-models-default-"));
  const agentDir = join(root, "agent");
  const plainProject = join(root, "plain");
  const shadowedProject = join(root, "shadowed");
  const untrustedProject = join(root, "untrusted");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousOffline = process.env.PI_OFFLINE;
  const counterKey = "__piWebModelsDefaultCounter";
  globalThis[counterKey] = 0;

  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
  t.after(async () => {
    delete globalThis[counterKey];
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = previousOffline;
    invalidateModelRuntimeWithExtensions();
    invalidateModelsCache();
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await mkdir(plainProject, { recursive: true });
  await mkdir(join(shadowedProject, ".pi"), { recursive: true });
  await mkdir(join(untrustedProject, ".pi"), { recursive: true });
  for (const dir of [plainProject, shadowedProject, untrustedProject]) allowFileRoot(dir);

  await writeFile(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      acme: {
        baseUrl: "https://example.invalid/v1",
        apiKey: "sk-test",
        api: "openai-completions",
        models: [{ id: "one", name: "Acme One" }],
      },
    },
  }));
  await writeFile(join(agentDir, "extensions", "counter.ts"), `
export default function () {
  (globalThis as any)[${JSON.stringify(counterKey)}] += 1;
}
`);
  await writeFile(join(shadowedProject, ".pi", "settings.json"), JSON.stringify({
    defaultThinkingLevel: "low",
  }));
  await writeFile(join(untrustedProject, ".pi", "settings.json"), JSON.stringify({
    defaultThinkingLevel: "low",
  }));
  new ProjectTrustStore(agentDir).set(shadowedProject, true);

  invalidateModelRuntimeWithExtensions();

  // Saving thinkingLevel alone must not load extensions.
  const resThinking = await putDefault({ cwd: plainProject, thinkingLevel: "high" });
  assert.equal(resThinking.status, 200);
  assert.equal(globalThis[counterKey], 0, "saving thinkingLevel must not build a ModelRuntime");
  const savedGlobal = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8"));
  assert.equal(savedGlobal.defaultThinkingLevel, "high");

  // Trusted project setting shadows global defaultThinkingLevel -> 409 without building a runtime.
  const resShadowed = await putDefault({ cwd: shadowedProject, thinkingLevel: "medium" });
  assert.equal(resShadowed.status, 409);
  assert.equal((await resShadowed.json()).reason, "project-scope");
  assert.equal(globalThis[counterKey], 0);

  // Untrusted project .pi/settings.json is ignored.
  const resUntrusted = await putDefault({ cwd: untrustedProject, thinkingLevel: "medium" });
  assert.equal(resUntrusted.status, 200);
  assert.equal(globalThis[counterKey], 0);

  // Saving defaultModel validates against visible models via the shared runtime once across folders.
  const resModelA = await putDefault({ cwd: plainProject, provider: "acme", modelId: "one" });
  assert.equal(resModelA.status, 200);
  assert.equal(globalThis[counterKey], 1);
  const resModelB = await putDefault({ cwd: untrustedProject, provider: "acme", modelId: "one" });
  assert.equal(resModelB.status, 200);
  assert.equal(globalThis[counterKey], 1, "second folder reuses the shared extension runtime");
});
