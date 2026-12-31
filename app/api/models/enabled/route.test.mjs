import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, beforeEach } from "node:test";
import { createJiti } from "jiti";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-enabled-route-")));
const agentDir = join(root, "agent");
const project = join(root, "project");
const settingsFile = join(agentDir, "settings.json");
mkdirSync(agentDir);
mkdirSync(project);
const previous = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PI_OFFLINE: process.env.PI_OFFLINE };
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.PI_OFFLINE = "1";
const provider = (...ids) => ({
  baseUrl: "https://example.invalid/v1", apiKey: "sk-test", api: "openai-completions", models: ids.map((id) => ({ id })),
});
writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { acme: provider("one", "two", "four"), other: provider("three") } }));
after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { GET, PUT } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
allowFileRoot(project);

const scope = (enabledModels) => writeFileSync(settingsFile, JSON.stringify({ theme: "kept", ...(enabledModels ? { enabledModels } : {}) }));
const saved = () => JSON.parse(readFileSync(settingsFile, "utf8"));
beforeEach(() => scope(["acme/one", "other/three"]));

async function put(body) {
  const response = await PUT(new Request("http://localhost/api/models/enabled", { method: "PUT", body: JSON.stringify({ cwd: project, ...body }) }));
  return { status: response.status, body: await response.json() };
}

test("an edit is written to the global settings and answered with the new view", async () => {
  const before = await GET(new Request(`http://localhost/api/models/enabled?cwd=${encodeURIComponent(project)}`));
  assert.equal(before.status, 200);

  const answer = await put({ op: "models", refs: ["acme/two"], enabled: true });
  assert.equal(answer.status, 200);
  assert.notDeepEqual(answer.body, await before.json());
  assert.deepEqual([...saved().enabledModels].sort(), ["acme/one", "acme/two", "other/three"].sort());
  assert.equal(saved().theme, "kept");

  // With every model on there is nothing left to limit.
  assert.equal((await put({ op: "provider", provider: "acme", enabled: true })).status, 200);
  assert.deepEqual(saved(), { theme: "kept" });
  scope(["acme/one"]);
  assert.equal((await put({ op: "clear" })).status, 200);
  assert.deepEqual(saved(), { theme: "kept" });
});

test("the last enabled model stays enabled", async () => {
  assert.equal((await put({ op: "provider", provider: "other", enabled: false })).status, 200);
  assert.deepEqual(saved().enabledModels, ["acme/one"]);
  const refused = await put({ op: "models", refs: ["acme/one"], enabled: false });
  assert.equal(refused.status, 409);
  assert.ok(refused.body.reason);
  assert.deepEqual(saved().enabledModels, ["acme/one"]);
});

test("a provider renamed in models.json keeps its models enabled", async () => {
  scope(["former/one", "other/three"]);
  assert.equal((await put({ op: "resync", renames: [{ from: "former", to: "acme" }] })).status, 200);
  assert.deepEqual(saved().enabledModels, ["acme/one", "other/three"]);
});

test("a request that cannot be carried out changes nothing", async () => {
  const before = saved();
  for (const body of [
    { op: "unknown" },
    { op: "models", refs: ["acme/two"] },
    { op: "models", refs: "acme/two", enabled: true },
    { op: "provider", enabled: true },
    { op: "resync", renames: [{ from: "acme" }] },
    { op: "clear", cwd: 1 },
    { op: "clear", cwd: join(root, "missing") },
    { op: "clear", cwd: join(agentDir, "models.json") },
  ]) assert.equal((await put(body)).status, 400, JSON.stringify(body));
  assert.equal((await put({ op: "clear", cwd: agentDir })).status, 403);
  assert.deepEqual(saved(), before);
});
