import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const agentDir = mkdtempSync(join(tmpdir(), "pi-web-credential-routes-"));
const authFile = join(agentDir, "auth.json");
const previous = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PI_OFFLINE: process.env.PI_OFFLINE };
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.PI_OFFLINE = "1";
after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(agentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { POST: saveKey, DELETE: removeKey } = await jiti.import("./api-key/[provider]/route.ts");
const { POST: logout } = await jiti.import("./logout/[provider]/route.ts");

const store = (credentials) => writeFileSync(authFile, JSON.stringify(credentials));
const stored = () => JSON.parse(readFileSync(authFile, "utf8"));
const at = (provider) => ({ params: Promise.resolve({ provider }) });
const request = (body) => new Request("http://localhost/", { method: "POST", ...(body ? { body: JSON.stringify(body) } : {}) });

test("an API key is saved trimmed beside the others, and removed", async () => {
  const other = { type: "api_key", key: "kept" };
  store({ other });
  const response = await saveKey(request({ apiKey: "  sk-test \n" }), at("deepseek"));
  assert.equal(response.status, 200, await response.text());
  assert.equal(stored().deepseek.type, "api_key");
  assert.equal(stored().deepseek.key, "sk-test");
  assert.equal((await removeKey(request(), at("deepseek"))).status, 200);
  assert.deepEqual(stored(), { other });
});

test("a key that cannot be saved leaves the stored ones alone", async () => {
  const before = { deepseek: { type: "api_key", key: "kept" } };
  store(before);
  for (const apiKey of [undefined, "", "  ", 1, null]) {
    assert.equal((await saveKey(request({ apiKey }), at("deepseek"))).status, 400, String(apiKey));
  }
  for (const serverUrl of [undefined, "localhost:8080", "file:///etc/hosts"]) {
    assert.equal((await saveKey(request({ serverUrl }), at("llama.cpp"))).status, 400, String(serverUrl));
  }
  const unknown = await saveKey(request({ apiKey: "sk-test" }), at("no-such-provider"));
  assert.equal(unknown.status, 500);
  assert.match((await unknown.json()).error, /no-such-provider does not support API key login/);
  assert.deepEqual(stored(), before);
});

test("removing a key keeps a sign-in, and signing out keeps a key", async () => {
  const signedIn = { anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 } };
  store(signedIn);
  assert.equal((await removeKey(request(), at("anthropic"))).status, 409);
  assert.deepEqual(stored(), signedIn);
  assert.equal((await logout(request(), at("anthropic"))).status, 200);
  assert.deepEqual(stored(), {});

  const withKey = { anthropic: { type: "api_key", key: "kept" } };
  store(withKey);
  assert.equal((await logout(request(), at("anthropic"))).status, 409);
  assert.equal((await logout(request(), at("deepseek"))).status, 400, "a provider without a sign-in");
  assert.deepEqual(stored(), withKey);
});
