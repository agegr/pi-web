import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const originalPassword = process.env.PI_WEB_PASSWORD;
// Without the variable the stored password counts: not that of whoever runs the tests.
process.env.PI_CODING_AGENT_DIR = join(tmpdir(), "pi-web-no-agent-dir");
const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { proxy } = await jiti.import("../proxy.ts");
const { createWebSessionToken } = await jiti.import("./web-auth.ts");
const { getAuthRetryAfterMs, recordAuthFailure, recordAuthSuccess } = await import("./auth-throttle.ts");

before(() => { process.env.PI_WEB_PASSWORD = "secret"; });
beforeEach(() => { recordAuthSuccess(); });
after(() => {
  recordAuthSuccess();
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
});

function request(path, headers = {}) {
  return new NextRequest(`http://localhost${path}`, {
    headers: { Host: "localhost", ...headers },
  });
}

test("redirects page navigation to the login page and preserves its query", () => {
  const response = proxy(request("/?session=abc"));
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("location"), "http://localhost/login?next=%2F%3Fsession%3Dabc");
});

test("accepts a signed session for pages", () => {
  const token = createWebSessionToken("secret");
  const response = proxy(request("/", { Cookie: `pi_web_session=${token}` }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-middleware-next"), "1");
});

test("either session cookie signs in, whatever the other holds", () => {
  const token = createWebSessionToken("secret");
  const other = createWebSessionToken("another Pi Web's password");
  for (const cookie of [
    `pi_web_session_http=${token}`,
    `pi_web_session=${other}; pi_web_session_http=${token}`,
    `pi_web_session=${token}; pi_web_session_http=${other}`,
  ]) {
    assert.equal(proxy(request("/", { Cookie: cookie })).status, 200, cookie);
  }
  assert.equal(proxy(request("/", { Cookie: `pi_web_session=${other}; pi_web_session_http=${other}` })).status, 307);
});

test("keeps Basic Auth compatibility for APIs but not pages", () => {
  const authorization = `Basic ${Buffer.from("pi:secret").toString("base64")}`;
  assert.equal(proxy(request("/api/sessions", { Authorization: authorization })).status, 200);
  assert.equal(proxy(request("/", { Authorization: authorization })).status, 307);
  assert.equal(proxy(request("/api/sessions")).status, 401);
});

test("leaves the login endpoint reachable without a session", () => {
  assert.equal(proxy(request("/login")).status, 200);
  assert.equal(proxy(request("/api/web-auth")).status, 200);
});

function basic(password) {
  return `Basic ${Buffer.from(`pi:${password}`).toString("base64")}`;
}

test("a wrong Basic password blocks further attempts, even with the right password", () => {
  assert.equal(proxy(request("/api/sessions", { Authorization: basic("guess") })).status, 401);
  assert.ok(getAuthRetryAfterMs() > 0);

  for (const path of ["/api/sessions", "/api/web-auth"]) {
    const response = proxy(request(path, { Authorization: basic("secret") }));
    assert.equal(response.status, 429, path);
    assert.equal(response.headers.get("retry-after"), "1");
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("GET /api/web-auth cannot be used to check Basic passwords without the throttle", () => {
  assert.equal(proxy(request("/api/web-auth", { Authorization: basic("guess") })).status, 200);
  assert.ok(getAuthRetryAfterMs() > 0);
  assert.equal(proxy(request("/api/web-auth", { Authorization: basic("guess-2") })).status, 429);
});

test("a signed session keeps working while Basic attempts are blocked", () => {
  proxy(request("/api/sessions", { Authorization: basic("guess") }));
  const token = createWebSessionToken("secret");
  const response = proxy(request("/api/sessions", {
    Authorization: basic("guess"),
    Cookie: `pi_web_session=${token}`,
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-middleware-next"), "1");
});

test("only Basic credentials count as password attempts", () => {
  assert.equal(proxy(request("/api/sessions", { Authorization: "Bearer token" })).status, 401);
  assert.equal(getAuthRetryAfterMs(), 0);
});

test("a Basic success does not reset earlier failures", () => {
  recordAuthFailure(Date.now() - 2_000);
  assert.equal(getAuthRetryAfterMs(), 0);
  assert.equal(proxy(request("/api/sessions", { Authorization: basic("secret") })).status, 200);

  assert.equal(proxy(request("/api/sessions", { Authorization: basic("guess") })).status, 401);
  // The second failure in a row doubles the block instead of starting over.
  assert.ok(getAuthRetryAfterMs() > 1_000);
});

test("the page's own requests get a plain 401 that says Pi Web signed it out", async () => {
  const expired = createWebSessionToken("secret", Date.now() - 31 * 24 * 60 * 60 * 1000);
  const fromPage = [
    // Plain http on a LAN address: no Fetch Metadata, only the page's address.
    { Referer: "http://localhost/?session=abc", Cookie: `pi_web_session=${expired}` },
    { Referer: "http://localhost/" },
    // A browser that keeps the Referer to itself still marks a fetch, a stream or an image.
    { "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin" },
    { "Sec-Fetch-Dest": "image", "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Site": "same-origin" },
  ];
  for (const headers of fromPage) {
    const response = proxy(request("/api/agent/running", headers));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), null, JSON.stringify(headers));
    assert.deepEqual(await response.json(), { error: "Authentication required", code: "signed_out" });
  }
  // None of it is a password guess.
  assert.equal(getAuthRetryAfterMs(), 0);
});

test("API clients and an /api URL opened by hand keep the Basic challenge", () => {
  const challenged = [
    {},
    { Accept: "*/*" },
    { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none" },
    { Referer: "http://elsewhere.example/" },
    { Referer: "http://localhost:8080/" },
  ];
  for (const headers of challenged) {
    const response = proxy(request("/api/sessions", headers));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), 'Basic realm="Pi Web", charset="UTF-8"', JSON.stringify(headers));
  }
});

test("rejects same-site GET requests even when a valid session cookie is attached", () => {
  const token = createWebSessionToken("secret");
  const response = proxy(request("/api/sessions", {
    Cookie: `pi_web_session=${token}`,
    "Sec-Fetch-Site": "same-site",
    "Sec-Fetch-Mode": "no-cors",
    "Sec-Fetch-Dest": "image",
  }));
  assert.equal(response.status, 403);
});
