import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  PlannotatorHost,
  PLANNOTATOR_REQUEST_CHANNEL,
  PLANNOTATOR_SESSION_OPENED_CHANNEL,
  PLANNOTATOR_SESSION_CLOSED_CHANNEL,
  plannotatorLoopbackBase,
  parsePlanReviewOpened,
  parsePlanReviewClosed,
  requestPlanMode,
} = await jiti.import("./plannotator-host.ts");

function fakeBus() {
  const listeners = new Map();
  return {
    listeners,
    on(channel, handler) {
      const set = listeners.get(channel) ?? new Set();
      set.add(handler);
      listeners.set(channel, set);
      return () => {
        set.delete(handler);
        if (set.size === 0) listeners.delete(channel);
      };
    },
    emit(channel, data) {
      for (const handler of [...(listeners.get(channel) ?? [])]) handler(data);
    },
  };
}

function respondedPlanMode(bus, reply) {
  bus.on(PLANNOTATOR_REQUEST_CHANNEL, (request) => {
    if (request.action !== "plan-mode") return;
    request.respond(reply(request.payload?.mode));
  });
}

test("a review URL maps to the plugin server on loopback with its port kept", () => {
  assert.equal(plannotatorLoopbackBase("http://localhost:19432"), "http://127.0.0.1:19432");
  assert.equal(plannotatorLoopbackBase("http://plannotator.localhost:51234/?guide=x"), "http://127.0.0.1:51234");
  assert.equal(plannotatorLoopbackBase("https://review.example:8443"), "https://127.0.0.1:8443");
  for (const bad of ["", "not a url", "ftp://localhost:1", "http://localhost", "javascript:alert(1)"]) {
    assert.equal(plannotatorLoopbackBase(bad), null, bad);
  }
});

test("only plan-review events are read as plan reviews", () => {
  const opened = parsePlanReviewOpened({
    id: "pn-abc123",
    action: "plan-review",
    url: "http://localhost:4000",
    openedAt: 123,
  });
  assert.deepEqual(opened, { id: "pn-abc123", action: "plan-review", url: "http://localhost:4000", openedAt: 123 });
  assert.equal(parsePlanReviewOpened({ id: "pn-1", action: "code-review", url: "http://localhost:4000", openedAt: 1 }), null);
  assert.equal(parsePlanReviewOpened({ id: "pn-1", action: "plan-review", url: "not a url", openedAt: 1 }), null);
  assert.equal(parsePlanReviewOpened({ id: "", action: "plan-review", url: "http://localhost:4000", openedAt: 1 }), null);
  const closed = parsePlanReviewClosed({
    id: "pn-abc123",
    action: "plan-review",
    url: "http://localhost:4000",
    openedAt: 123,
    outcome: "approved",
    closedAt: 200,
  });
  assert.equal(closed.outcome, "approved");
  assert.equal(closed.closedBy, undefined);
  const stopped = parsePlanReviewClosed({
    id: "pn-abc123",
    action: "plan-review",
    url: "http://localhost:4000",
    openedAt: 123,
    outcome: "closed",
    closedBy: "stopped",
    closedAt: 200,
  });
  assert.equal(stopped.closedBy, "stopped");
});

test("plan-mode requests answer by phase, unavailable, and timeout", async () => {
  const bus = fakeBus();
  respondedPlanMode(bus, () => ({ status: "handled", result: { phase: "planning" } }));
  assert.deepEqual(await requestPlanMode(bus, "status", 50), { status: "handled", phase: "planning" });

  const unavailableBus = fakeBus();
  respondedPlanMode(unavailableBus, () => ({ status: "unavailable", error: "not ready" }));
  assert.deepEqual(await requestPlanMode(unavailableBus, "enter", 50), { status: "unavailable", error: "not ready" });

  const silentBus = fakeBus();
  assert.deepEqual(await requestPlanMode(silentBus, "toggle", 15), { status: "timeout" });
});

test("host follows the phase and announces plan reviews from the bus", async () => {
  const bus = fakeBus();
  const events = [];
  let present = true;
  let currentPhase = "idle";
  respondedPlanMode(bus, (mode) => {
    if (mode === "enter") currentPhase = "planning";
    else if (mode === "exit") currentPhase = "idle";
    return { status: "handled", result: { phase: currentPhase } };
  });
  const host = new PlannotatorHost({
    bus,
    emit: (event) => events.push(event),
    hasExtension: () => present,
    fetch: async () => new Response("{}"),
  });

  const entered = await host.setPlanMode("enter");
  assert.equal(entered.status, "handled");
  assert.deepEqual(events.at(-1), { type: "plannotator_plan_mode", available: true, phase: "planning" });
  assert.deepEqual(host.snapshotEvents()[0], {
    type: "plannotator_plan_mode", available: true, phase: "planning",
  });

  bus.emit(PLANNOTATOR_SESSION_OPENED_CHANNEL, {
    id: "pn-1", action: "code-review", url: "http://localhost:4000", openedAt: 10,
  });
  assert.equal(
    host.snapshotEvents().some((event) => event.type === "plannotator_plan_review_opened"),
    false,
    "a code review is not a plan review",
  );

  bus.emit(PLANNOTATOR_SESSION_OPENED_CHANNEL, {
    id: "pn-2", action: "plan-review", url: "http://localhost:4001", openedAt: 20,
  });
  assert.deepEqual(events.at(-1), {
    type: "plannotator_plan_review_opened",
    review: { id: "pn-2", url: "http://localhost:4001", openedAt: 20 },
  });
  assert.deepEqual(host.snapshotEvents().map((event) => event.type), [
    "plannotator_plan_mode",
    "plannotator_plan_review_opened",
  ]);

  bus.emit(PLANNOTATOR_SESSION_CLOSED_CHANNEL, {
    id: "pn-2", action: "plan-review", url: "http://localhost:4001", openedAt: 20,
    outcome: "approved", closedAt: 30,
  });
  assert.equal(
    host.snapshotEvents().some((event) => event.type === "plannotator_plan_review_opened"),
    false,
  );
  const closed = events.find((event) => event.type === "plannotator_plan_review_closed");
  assert.deepEqual(closed, { type: "plannotator_plan_review_closed", id: "pn-2", outcome: "approved" });

  bus.emit(PLANNOTATOR_SESSION_OPENED_CHANNEL, {
    id: "pn-3", action: "plan-review", url: "http://localhost:4002", openedAt: 40,
  });
  const beforeDispose = events.length;
  host.dispose();
  assert.equal((bus.listeners.get(PLANNOTATOR_SESSION_OPENED_CHANNEL)?.size ?? 0), 0);
  assert.equal((bus.listeners.get(PLANNOTATOR_SESSION_CLOSED_CHANNEL)?.size ?? 0), 0);
  bus.emit(PLANNOTATOR_SESSION_CLOSED_CHANNEL, {
    id: "pn-3", action: "plan-review", url: "http://localhost:4002", openedAt: 40,
    outcome: "closed", closedBy: "stopped", closedAt: 50,
  });
  assert.equal(events.length, beforeDispose, "nothing after dispose");

  present = false;
  const afterDispose = await host.setPlanMode("enter");
  assert.equal(afterDispose.status, "unavailable");
});

test("host reads the plan without exposing the server nonce and submits decisions with it", async () => {
  const bus = fakeBus();
  const events = [];
  const calls = [];
  let decisionResponse = { ok: true, savedPath: "/tmp/plan.md" };
  let decisionStatus = 200;
  const fakeFetch = async (url, init = {}) => {
    const target = new URL(String(url));
    calls.push({ url: target, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
    if (target.pathname === "/api/plan") {
      return new Response(JSON.stringify({
        plan: "# Plan\n\n- [ ] step",
        planRevision: 2,
        serverSession: "secret-nonce",
        planPath: "PLAN.md",
        versionInfo: { version: 3, totalVersions: 4 },
        previousPlan: "# Old plan",
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (target.pathname === "/api/approve" || target.pathname === "/api/deny") {
      return new Response(JSON.stringify(decisionResponse), {
        status: decisionStatus,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  };
  const host = new PlannotatorHost({
    bus,
    emit: (event) => events.push(event),
    hasExtension: () => true,
    fetch: fakeFetch,
  });
  bus.emit(PLANNOTATOR_SESSION_OPENED_CHANNEL, {
    id: "pn-9", action: "plan-review", url: "http://localhost:19432", openedAt: 5,
  });

  const review = await host.loadReview();
  assert.equal(review.plan, "# Plan\n\n- [ ] step");
  assert.equal(review.planRevision, 2);
  assert.equal(review.planPath, "PLAN.md");
  assert.deepEqual(review.versionInfo, { version: 3, totalVersions: 4 });
  assert.equal(review.previousPlan, "# Old plan");
  assert.equal(JSON.stringify(review).includes("secret-nonce"), false, "the nonce stays on the server");
  assert.equal(calls[0].url.origin, "http://127.0.0.1:19432");

  const saved = await host.decide("approve", { feedback: "Looks good", planRevision: 2 });
  assert.deepEqual(saved, { savedPath: "/tmp/plan.md" });
  const approve = calls.find((call) => call.url.pathname === "/api/approve");
  assert.equal(approve.method, "POST");
  assert.deepEqual(approve.body, { serverSession: "secret-nonce", planRevision: 2, feedback: "Looks good" });

  await assert.rejects(host.decide("deny", { feedback: "  " }), (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.refusal, true);
    return true;
  });

  decisionStatus = 409;
  decisionResponse = {
    error: "The plan was revised while you were reviewing it.",
    code: "plan_revised",
    planRevision: 4,
  };
  await assert.rejects(host.decide("deny", { feedback: "Change step 2", planRevision: 2 }), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.code, "plan_revised");
    assert.equal(error.planRevision, 4);
    return true;
  });
  const deny = calls.find((call) => call.url.pathname === "/api/deny");
  assert.deepEqual(deny.body, { serverSession: "secret-nonce", planRevision: 2, feedback: "Change step 2" });
  host.dispose();
});

test("a decision with no open review is refused as already closed", async () => {
  const bus = fakeBus();
  const host = new PlannotatorHost({
    bus,
    emit: () => {},
    hasExtension: () => true,
    fetch: async () => new Response("{}"),
  });
  await assert.rejects(host.decide("approve", {}), (error) => {
    assert.equal(error.status, 409);
    assert.equal(error.refusal, true);
    return true;
  });
});

test("an unavailable session replays its authoritative state after the first probe", async () => {
  const bus = fakeBus();
  const events = [];
  const host = new PlannotatorHost({
    bus,
    emit: (event) => events.push(event),
    hasExtension: () => false,
    fetch: async () => new Response("{}"),
  });
  assert.deepEqual(host.snapshotEvents(), [], "no guess before the plugin has answered");
  await host.refresh();
  assert.deepEqual(events, [{ type: "plannotator_plan_mode", available: false, phase: "idle" }]);
  assert.deepEqual(host.snapshotEvents(), [
    { type: "plannotator_plan_mode", available: false, phase: "idle" },
  ]);
});

test("an unanswered plan-mode request marks the mode unavailable and retries", async (t) => {
  const bus = fakeBus();
  const events = [];
  let handled = false;
  const originalSetTimeout = globalThis.setTimeout;
  const retries = [];
  t.after(() => { globalThis.setTimeout = originalSetTimeout; });
  globalThis.setTimeout = ((fn, ms, ...args) => {
    if (ms === 3000) {
      retries.push(() => fn(...args));
      return { unref() {} };
    }
    return originalSetTimeout(fn, ms, ...args);
  });
  bus.on(PLANNOTATOR_REQUEST_CHANNEL, (request) => {
    if (request.action !== "plan-mode") return;
    request.respond(handled
      ? { status: "handled", result: { phase: "planning" } }
      : { status: "unavailable", error: "not ready" });
  });
  const host = new PlannotatorHost({
    bus,
    emit: (event) => events.push(event),
    hasExtension: () => true,
    fetch: async () => new Response("{}"),
  });
  const reply = await host.setPlanMode("status");
  assert.equal(reply.status, "unavailable");
  assert.equal(reply.available, false);
  assert.deepEqual(events.at(-1), { type: "plannotator_plan_mode", available: false, phase: "idle" });
  assert.equal(retries.length, 1, "a retry is scheduled");
  handled = true;
  retries[0]();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events.at(-1), { type: "plannotator_plan_mode", available: true, phase: "planning" });
  host.dispose();
});
