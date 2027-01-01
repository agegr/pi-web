import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, beforeEach } from "node:test";
import { createJiti } from "jiti";

const saved = Object.fromEntries(["PI_CODING_AGENT_DIR", "HOME", "USERPROFILE", "PI_OFFLINE", "ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]
  .map((name) => [name, process.env[name]]));
const root = await mkdtemp(join(tmpdir(), "pi-web-extra-usage-"));
for (const name of Object.keys(saved)) delete process.env[name];
process.env.HOME = root;
process.env.USERPROFILE = root;
process.env.PI_OFFLINE = "1";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { startRpcSession } = await jiti.import("./rpc-manager.ts");

after(async () => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => { delete globalThis[Symbol.for("pi-web:anthropic-extra-usage-warned")]; });

const OAUTH = { type: "oauth", refresh: "r", access: "sk-ant-oat-test", expires: Date.now() + 3_600_000 };

/** A real session in an agent folder of its own, signed in as `anthropic` says; its notices about extra usage. */
async function warnings(t, { anthropic, settings = {}, model = "claude-opus-5" }) {
  const dir = await mkdtemp(join(root, "agent-"));
  process.env.PI_CODING_AGENT_DIR = dir;
  await mkdir(join(dir, "extensions"));
  await writeFile(join(dir, "auth.json"), JSON.stringify({ ...(anthropic ? { anthropic } : {}), openai: { type: "api_key", key: "k" } }));
  const provider = model.startsWith("claude") ? "anthropic" : "openai";
  await writeFile(join(dir, "settings.json"), JSON.stringify({ defaultProvider: provider, defaultModel: model, ...settings }));
  const { session } = await startRpcSession(`__new__${randomUUID()}`, "", dir, {});
  t.after(() => session.shutdown());
  await session.waitUntilReady();
  assert.equal(session.inner.model?.provider, provider, "the session runs on the model under test");
  const read = async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const notices = [];
    session.onEvent((event) => {
      if (event.method === "notify" && /extra usage/.test(event.message)) notices.push(event.notifyType);
    })();
    return notices;
  };
  return { session, read };
}

test("a subscription sign-in warns once per server, to every stream of that session", async (t) => {
  const first = await warnings(t, { anthropic: OAUTH });
  assert.deepEqual(await first.read(), ["warning"]);
  assert.deepEqual(await first.read(), ["warning"], "a page opened later is told too");
  const second = await warnings(t, { anthropic: OAUTH });
  assert.deepEqual(await second.read(), [], "as the TUI: once per process");
});

test("an API key, the setting and another provider's model say nothing", async (t) => {
  assert.deepEqual(await (await warnings(t, { anthropic: { type: "api_key", key: "sk-ant-api-test" } })).read(), []);
  assert.deepEqual(await (await warnings(t, { anthropic: OAUTH, settings: { warnings: { anthropicExtraUsage: false } } })).read(), []);
  assert.deepEqual(await (await warnings(t, { anthropic: OAUTH, model: "gpt-5.4" })).read(), []);
});

test("switching to an Anthropic model warns then", async (t) => {
  const { session, read } = await warnings(t, { anthropic: OAUTH, model: "gpt-5.4" });
  await session.send({ type: "set_model", provider: "anthropic", modelId: "claude-opus-5" });
  assert.deepEqual(await read(), ["warning"]);
});

test("a subscription token from the environment warns", async (t) => {
  process.env.ANTHROPIC_OAUTH_TOKEN = "sk-ant-oat-test";
  t.after(() => { delete process.env.ANTHROPIC_OAUTH_TOKEN; });
  assert.deepEqual(await (await warnings(t, {})).read(), ["warning"]);
});
