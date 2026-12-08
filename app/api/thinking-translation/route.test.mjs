import assert from "node:assert/strict";
import test, { beforeEach, afterEach } from "node:test";
import { createRequire } from "node:module";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const require = createRequire(import.meta.url);
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd(), "server-only": require.resolve("next/dist/compiled/server-only/empty.js") } });
const { GET, POST } = await jiti.import("./route.ts");
const { proxy, config } = await jiti.import("../../../proxy.ts");
const { createWebSessionToken } = await jiti.import("../../../lib/web-auth.ts");
const { recordAuthSuccess } = await jiti.import("../../../lib/auth-throttle.ts");
const env = { PI_WEB_PASSWORD: "test-password", PI_WEB_BAIDU_APP_ID: "test-app", PI_WEB_BAIDU_SECRET: "test-secret" };
let saved;
let calls;
beforeEach((t) => {
  saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  recordAuthSuccess();
  calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init]);
    return Response.json({ trans_result: [{ src: init.body.get("q"), dst: "这是译文" }] });
  });
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
const endpoint = "http://localhost/api/thinking-translation";
const cookie = () => `pi_web_session=${createWebSessionToken(env.PI_WEB_PASSWORD)}`;
function request({ body, headers = {}, auth = true, method = body === undefined ? "GET" : "POST" } = {}) {
  return new NextRequest(endpoint, {
    method, body, ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
    headers: { host: "localhost", ...(auth ? { cookie: cookie() } : {}), ...(method === "POST" ? { "content-type": "application/json" } : {}), ...headers },
  });
}
async function throughProxy(req) {
  const response = proxy(req);
  return response.headers.get("x-middleware-next") === "1" ? (req.method === "GET" ? GET(req) : POST(req)) : response;
}
const valid = JSON.stringify({ text: "A useful English thought 🚀." });

async function expectJson(response, status, value) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), value);
}

test("uses the existing proxy route chain, forbids anonymous and cross-site requests before any paid call", async () => {
  assert.ok(config.matcher.includes("/api/:path*"));
  assert.equal((await throughProxy(request({ auth: false, body: valid }))).status, 401);
  assert.equal((await throughProxy(request({ auth: false }))).status, 401);
  const untrusted = { origin: "http://untrusted.example", "sec-fetch-site": "cross-site" };
  assert.equal((await throughProxy(request({ headers: untrusted, body: valid }))).status, 403);
  await expectJson(await POST(request({ headers: untrusted, body: valid })), 403, { error: "request-denied" });
  await expectJson(GET(request({ headers: untrusted })), 403, { error: "request-denied" });
  assert.equal(calls.length, 0);
});

test("requires both server credentials AND the existing password; GET exposes only an enabled flag", async () => {
  for (const key of Object.keys(env)) {
    delete process.env[key];
    await expectJson(await throughProxy(request()), 200, { enabled: false });
    await expectJson(await throughProxy(request({ body: valid })), 503, { error: "not-configured" });
    process.env[key] = env[key];
  }
  await expectJson(await throughProxy(request()), 200, { enabled: true });
  assert.equal(calls.length, 0);
});

test("checks media type, exact JSON text shape, actual body bytes and the request read deadline", async () => {
  await expectJson(await throughProxy(request({ body: valid, headers: { "content-type": "text/plain" } })), 415, { error: "invalid-content-type" });
  for (const body of ["{", "null", "42", "[]", "{}", '{"text":"Some words.","to":"en"}']) {
    await expectJson(await throughProxy(request({ body })), 400, { error: "invalid-body" });
  }
  for (const text of [15, "", "纯中文", "这是主要用中文写的一段说明，只夹着 some English", "git pull", "Words with `code`", "One line\nTwo lines", `Some English ${"🚀".repeat(2000)}`]) {
    await expectJson(await throughProxy(request({ body: JSON.stringify({ text }) })), 400, { error: "invalid-text" });
  }
  const bytes = new TextEncoder().encode("x".repeat(13_000));
  for (const headers of [{}, { "content-length": "12" }]) {
    const body = new ReadableStream({ start(c) { c.enqueue(bytes); c.enqueue(bytes); c.close(); } });
    await expectJson(await throughProxy(request({ body, headers })), 413, { error: "too-large" });
  }
  let cancelled = false;
  const stalled = new ReadableStream({ cancel() { cancelled = true; } });
  const keepAlive = setTimeout(() => {}, 3_250);
  try {
    await expectJson(await throughProxy(request({ body: stalled })), 400, { error: "invalid-body" });
    assert.equal(cancelled, true);
  } finally { clearTimeout(keepAlive); }
  assert.equal(calls.length, 0);
});

test("authenticated English-dominant mixed text passes the same server filter", async () => {
  const text = "The next sentence mentions the label 样例 in its text.";
  await expectJson(await throughProxy(request({ body: JSON.stringify({ text }) })), 200, { translation: "这是译文" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].body.get("q"), text);
});

test("authenticated success has only the translation, no source or account data", async () => {
  await expectJson(await throughProxy(request({ body: valid })), 200, { translation: "这是译文" });
  assert.equal(calls.length, 1);
});
