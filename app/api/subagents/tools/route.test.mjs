import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-subagent-tools-route-"));
const agentDir = join(root, "agent");
const cwd = join(root, "project");
const denied = join(root, "denied");
await mkdir(join(agentDir, "extensions"), { recursive: true });
await mkdir(cwd, { recursive: true });
await mkdir(denied, { recursive: true });
await writeFile(join(agentDir, "extensions", "route-tool.ts"), `
export default function (pi: any) {
  pi.registerTool({
    name: "route_tool", label: "Route tool", description: "Registered by the route test",
    parameters: { type: "object", properties: {} },
    execute: async () => ({ content: [{ type: "text", text: "ok" }] }),
  });
}
`);

const savedEnv = {
  agentDir: process.env.PI_CODING_AGENT_DIR,
  home: process.env.HOME,
  userProfile: process.env.USERPROFILE,
  offline: process.env.PI_OFFLINE,
};
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.HOME = join(root, "home");
process.env.USERPROFILE = join(root, "home");
process.env.PI_OFFLINE = "1";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { invalidateModelRuntimeWithExtensions } = await jiti.import("../../../../lib/model-runtime.ts");
allowFileRoot(cwd);

after(async () => {
  invalidateModelRuntimeWithExtensions();
  for (const [key, value] of [
    ["PI_CODING_AGENT_DIR", savedEnv.agentDir],
    ["HOME", savedEnv.home],
    ["USERPROFILE", savedEnv.userProfile],
    ["PI_OFFLINE", savedEnv.offline],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
});

function get(cwdParam) {
  const query = cwdParam === undefined ? "" : `?cwd=${encodeURIComponent(cwdParam)}`;
  return GET(new Request(`http://localhost/api/subagents/tools${query}`));
}

test("tools route refuses a missing, nonexistent or untrusted cwd", async () => {
  let response = await get();
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Valid cwd required" });

  response = await get(join(root, "missing"));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Valid cwd required" });

  response = await get(denied);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Access denied" });
});

test("tools route lists extension tools registered for the cwd", async () => {
  const response = await get(cwd);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(Array.isArray(body.tools), "response has a tools array");
  const tool = body.tools.find((item) => item.name === "route_tool");
  assert.ok(tool, "the extension's tool is listed");
  assert.equal(tool.description, "Registered by the route test");
  assert.equal(tool.sourceInfo?.path, join(agentDir, "extensions", "route-tool.ts"));
});
