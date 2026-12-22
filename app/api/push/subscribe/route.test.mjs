import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// The route keeps its records in the agent dir's web-push.json: a scratch one.
const scratch = await mkdtemp(join(tmpdir(), "pi-web-push-subscribe-route-"));
const agentDir = join(scratch, "agent");
const originalEnv = new Map(["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR"].map((key) => [key, process.env[key]]));
process.env.HOME = scratch;
process.env.USERPROFILE = scratch;
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(async () => {
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(scratch, { recursive: true, force: true });
});

const { POST, DELETE } = await createJiti(import.meta.url, { alias: { "@": process.cwd() } }).import("./route.ts");

const SUBSCRIPTION = {
  endpoint: "https://push.example.com/browser-1",
  keys: { p256dh: "p256dh-1", auth: "auth-1" },
};

function request(method, body) {
  const handler = method === "POST" ? POST : DELETE;
  return handler(new Request("http://localhost/api/push/subscribe", {
    method,
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

async function stored() {
  return JSON.parse(await readFile(join(agentDir, "web-push.json"), "utf8")).subscriptions;
}

test("a subscription records the kinds the browser asked for, both on when it names none", async () => {
  assert.equal((await request("POST", { subscription: SUBSCRIPTION, locale: "zh-CN" })).status, 200);
  assert.deepEqual(await stored(), [{ ...SUBSCRIPTION, locale: "zh-CN", turnComplete: true, needsInput: true }]);

  // A switch turned off re-sends the same subscription: it replaces the record.
  assert.equal((await request("POST", { subscription: SUBSCRIPTION, locale: "zh-CN", turnComplete: false, needsInput: true })).status, 200);
  assert.deepEqual(await stored(), [{ ...SUBSCRIPTION, locale: "zh-CN", turnComplete: false, needsInput: true }]);

  // Only `false` turns a kind off.
  await request("POST", { subscription: SUBSCRIPTION, locale: "en", turnComplete: "no", needsInput: false });
  assert.deepEqual(await stored(), [{ ...SUBSCRIPTION, locale: "en", turnComplete: true, needsInput: false }]);
});

test("DELETE forgets the subscription of the endpoint it names", async () => {
  const other = { ...SUBSCRIPTION, endpoint: "https://push.example.com/browser-2" };
  await request("POST", { subscription: SUBSCRIPTION, locale: "en" });
  await request("POST", { subscription: other, locale: "en" });

  const response = await request("DELETE", { endpoint: SUBSCRIPTION.endpoint });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual((await stored()).map((s) => s.endpoint), [other.endpoint]);

  // Already gone: nothing to do, still ok.
  assert.equal((await request("DELETE", { endpoint: SUBSCRIPTION.endpoint })).status, 200);
  assert.deepEqual((await stored()).map((s) => s.endpoint), [other.endpoint]);
});

test("requests that name no valid subscription or endpoint are refused", async () => {
  for (const body of ["{", "null", { subscription: { ...SUBSCRIPTION, endpoint: "http://push.example.com/x" } }, { subscription: { endpoint: SUBSCRIPTION.endpoint } }]) {
    assert.equal((await request("POST", body)).status, 400, JSON.stringify(body));
  }
  const before = await stored();
  for (const body of ["{", "null", {}, { endpoint: 42 }, { endpoint: "http://push.example.com/browser-2" }]) {
    assert.equal((await request("DELETE", body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await stored(), before);
});
