import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { GET, POST } = await jiti.import("./route.ts");

function context(id) {
  return { params: Promise.resolve({ id }) };
}

function withSessions(t, sessions) {
  const previous = globalThis.__piSessions;
  globalThis.__piSessions = new Map(sessions);
  t.after(() => {
    if (previous === undefined) delete globalThis.__piSessions;
    else globalThis.__piSessions = previous;
  });
}

const review = {
  id: "pn-abc123",
  url: "http://localhost:19432",
  openedAt: 1000,
  plan: "# Plan",
  planRevision: 2,
  planPath: "PLAN.md",
  versionInfo: { version: 3 },
};

test("GET returns the open plan review from a live session and nothing from a dead or absent one", async (t) => {
  const calls = [];
  const live = {
    isAlive: () => true,
    plannotator: { loadReview: async () => review },
  };
  const dead = {
    isAlive: () => false,
    plannotator: { loadReview: async () => { calls.push("dead"); return review; } },
  };
  withSessions(t, [["s-live", live], ["s-dead", dead]]);

  const found = await GET(new Request("http://localhost/api/agent/s-live/plan-review"), context("s-live"));
  assert.equal(found.status, 200);
  assert.equal(found.headers.get("cache-control"), "no-store");
  assert.deepEqual(await found.json(), { success: true, data: { open: true, ...review } });

  const missing = await GET(new Request("http://localhost/api/agent/s-dead/plan-review"), context("s-dead"));
  assert.deepEqual(await missing.json(), { success: true, data: { open: false } });
  const absent = await GET(new Request("http://localhost/api/agent/unknown/plan-review"), context("unknown"));
  assert.deepEqual(await absent.json(), { success: true, data: { open: false } });
  assert.deepEqual(calls, [], "a dead wrapper is never asked");
});

test("GET reports no open review when the wrapper has none", async (t) => {
  withSessions(t, [[
    "s-live",
    { isAlive: () => true, plannotator: { loadReview: async () => null } },
  ]]);
  const response = await GET(new Request("http://localhost/api/agent/s-live/plan-review"), context("s-live"));
  assert.deepEqual(await response.json(), { success: true, data: { open: false } });
});

test("POST validates the decision and forwards it to the live wrapper", async (t) => {
  const decisions = [];
  const live = {
    isAlive: () => true,
    plannotator: {
      decide: async (decision, input) => {
        decisions.push({ decision, input });
        return { savedPath: "/tmp/plan.md" };
      },
    },
  };
  withSessions(t, [["s-live", live]]);

  const ok = await POST(new Request("http://localhost/api/agent/s-live/plan-review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approve", feedback: " Notes ", planRevision: 2 }),
  }), context("s-live"));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { success: true, data: { ok: true } });
  assert.deepEqual(decisions, [{ decision: "approve", input: { feedback: "Notes", planRevision: 2 } }]);

  const deny = await POST(new Request("http://localhost/api/agent/s-live/plan-review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "deny", feedback: "redo" }),
  }), context("s-live"));
  assert.equal(deny.status, 200);
  assert.deepEqual(decisions[1], { decision: "deny", input: { feedback: "redo" } });

  for (const [body, status] of [
    ["not json", 400],
    [JSON.stringify({ decision: "maybe" }), 400],
    [JSON.stringify({ decision: "approve", feedback: 3 }), 400],
    [JSON.stringify({ decision: "approve", planRevision: -1 }), 400],
    [JSON.stringify({ decision: "deny", feedback: "  " }), 400],
  ]) {
    const response = await POST(new Request("http://localhost/api/agent/s-live/plan-review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }), context("s-live"));
    assert.equal(response.status, status, body);
  }

  const missing = await POST(new Request("http://localhost/api/agent/unknown/plan-review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approve" }),
  }), context("unknown"));
  assert.equal(missing.status, 404);

  withSessions(t, [["s-live", { isAlive: () => true, plannotator: null }]]);
  const noHost = await POST(new Request("http://localhost/api/agent/s-live/plan-review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approve" }),
  }), context("s-live"));
  assert.equal(noHost.status, 409);
});

test("POST passes a refusal's status, code and revision back to the page", async (t) => {
  const live = {
    isAlive: () => true,
    plannotator: {
      decide: async () => {
        throw Object.assign(new Error("The plan was revised while you were reviewing it."), {
          refusal: true,
          status: 409,
          code: "plan_revised",
          planRevision: 4,
        });
      },
    },
  };
  withSessions(t, [["s-live", live]]);
  const response = await POST(new Request("http://localhost/api/agent/s-live/plan-review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approve", planRevision: 2 }),
  }), context("s-live"));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: "The plan was revised while you were reviewing it.",
    code: "plan_revised",
    planRevision: 4,
  });
});
