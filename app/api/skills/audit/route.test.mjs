import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false,
});
const { POST } = await jiti.import("./route.ts");

async function callAudit(id, fetchImpl) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await POST(new Request("http://localhost/api/skills/audit", {
      method: "POST",
      body: JSON.stringify({ id }),
    }));
  } finally {
    globalThis.fetch = previousFetch;
  }
}

test("audit route returns the provider audits from skills.sh", async () => {
  let requested = "";
  const res = await callAudit("vercel-labs/skills/find-skills", async (url) => {
    requested = String(url);
    return Response.json({ audits: [{ provider: "Socket", status: "pass" }] });
  });
  assert.equal(requested, "https://skills.sh/api/v1/skills/audit/vercel-labs/skills/find-skills");
  assert.deepEqual(await res.json(), { audits: [{ provider: "Socket", status: "pass" }] });
});

test("audit route forwards a 404 as Fetch fail: 404", async () => {
  const res = await callAudit("owner/repo/skill", async () =>
    Response.json({ error: "not_found" }, { status: 404 }));
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Fetch fail: 404" });
});

test("audit route rejects a malformed id", async () => {
  const res = await callAudit("../etc/passwd", async () => {
    throw new Error("fetch must not run");
  });
  assert.equal(res.status, 400);
});
