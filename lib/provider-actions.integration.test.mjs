import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

// An extension registers a provider and declares its settings entry on the same bus
// message. The provider list route reads both from the extension-loaded runtime.
const root = await mkdtemp(join(tmpdir(), "pi-web-provider-actions-"));
const agentDir = join(root, "agent");
const home = join(root, "home");
const previous = {
  agentDir: process.env.PI_CODING_AGENT_DIR,
  home: process.env.HOME,
  userProfile: process.env.USERPROFILE,
  offline: process.env.PI_OFFLINE,
};
await mkdir(join(agentDir, "extensions", "qwenwork"), { recursive: true });
await mkdir(home, { recursive: true });
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.PI_OFFLINE = "1";

after(async () => {
  for (const [key, value] of [
    ["PI_CODING_AGENT_DIR", previous.agentDir],
    ["HOME", previous.home],
    ["USERPROFILE", previous.userProfile],
    ["PI_OFFLINE", previous.offline],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
});

await writeFile(join(agentDir, "extensions", "qwenwork", "index.js"), `export default function (pi) {
  pi.registerProvider("qwenwork", {
    baseUrl: "https://example.invalid/v1",
    apiKey: "sk-test",
    api: "openai-completions",
    models: [{ id: "qwen-1" }],
  });
  pi.events.emit("pi-web/v1/provider-action", { provider: "qwenwork", label: "Old", command: "qwenwork old" });
  pi.events.emit("pi-web/v1/provider-action", { provider: "qwenwork", label: "", command: "ignored" });
  pi.events.emit("pi-web/v1/provider-action", { provider: "qwenwork", label: "设置", command: "/qwenwork config" });
}
`);

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const providers = await jiti.import("../app/api/auth/providers/route.ts");
const { invalidateModelRuntimeWithExtensions } = await jiti.import("./model-runtime.ts");

test("the provider list carries the settings entry an extension declared", async () => {
  invalidateModelRuntimeWithExtensions();
  const body = await (await providers.GET()).json();
  assert.deepEqual(body.providerActions, {
    qwenwork: { provider: "qwenwork", label: "设置", command: "qwenwork config" },
  });
  assert.ok(body.apiKeyProviders.some((provider) => provider.id === "qwenwork"));
  // A refresh of the shared runtime keeps the registration it read at build time.
  const again = await (await providers.GET()).json();
  assert.deepEqual(again.providerActions, body.providerActions);
});
