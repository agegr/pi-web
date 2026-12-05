import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { canDeleteFamilyMember, getAgentStripMembers, getAgentsBadge, getSessionFamily, listSessionFamilies, sideChatNameFromText } = await createJiti(import.meta.url).import("./session-family.ts");

test("a side chat's name never cuts an emoji in half", () => {
  // The 40th code unit is the first half of the emoji's surrogate pair.
  const name = sideChatNameFromText(`${"x".repeat(39)}\u{1F600} and more text`);
  assert.equal(name, `${"x".repeat(39)}\u{1F600}…`);
  assert.equal(name.isWellFormed(), true);
});

function session(id, modified, relation) {
  return {
    path: `/tmp/${id}.jsonl`,
    id,
    cwd: "/tmp",
    created: modified,
    modified,
    messageCount: 1,
    firstMessage: id,
    ...(relation ? { relation } : {}),
  };
}

test("groups nested subagents under their main session and uses family activity for sorting", () => {
  const main = session("main", "2026-01-01T00:00:00.000Z");
  const child = session("child", "2026-01-04T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: "Explore", status: "completed",
  });
  const grandchild = session("grandchild", "2026-01-03T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "child", profile: "review", description: "Review", status: "running",
  });
  const newerRoot = session("newer-root", "2026-01-02T00:00:00.000Z");

  const families = listSessionFamilies([main, child, grandchild, newerRoot]);
  assert.deepEqual(families.map((family) => family.root.id), ["main", "newer-root"]);
  assert.deepEqual(families[0].subagents.map((item) => item.id), ["child", "grandchild"]);
  assert.equal(getSessionFamily([main, child, grandchild], "grandchild")?.root.id, "main");
});

test("does not promote orphaned or cyclic subagent metadata into the main session list", () => {
  const orphan = session("orphan", "2026-01-03T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "missing", profile: "explore", description: "Explore", status: "interrupted",
  });
  const a = session("a", "2026-01-01T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "b", profile: "a", description: "A", status: "interrupted",
  });
  const b = session("b", "2026-01-02T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "a", profile: "b", description: "B", status: "interrupted",
  });

  assert.deepEqual(listSessionFamilies([orphan, a, b]), []);
  assert.equal(getSessionFamily([orphan, a, b], "orphan"), null);
});

test("a fork is a family of its own, and its subagents fold into it, not into its origin", () => {
  const origin = session("origin", "2026-01-01T00:00:00.000Z");
  const fork = session("fork", "2026-01-01T00:00:00.000Z", { kind: "fork", originSessionId: "origin" });
  const forkAgent = session("fork-agent", "2026-01-02T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "fork", profile: "explore", description: "Explore", status: "completed",
  });

  const families = listSessionFamilies([fork, origin, forkAgent]);
  assert.deepEqual(families.map((family) => family.root.id), ["fork", "origin"]);
  assert.deepEqual(families[0].subagents.map((item) => item.id), ["fork-agent"]);
  assert.deepEqual(families[1].subagents, []);
  assert.equal(getSessionFamily([fork, origin, forkAgent], "fork-agent")?.root.id, "fork");
});

test("the Agents badge counts running subagents while any runs, else all of them", () => {
  const subagents = ["a", "b", "c"].map((id) => session(id, "2026-01-01T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: id, status: "completed",
  }));

  assert.deepEqual(getAgentsBadge(subagents, new Set()), { count: 3, running: false });
  // The main session and other families' runs do not count.
  assert.deepEqual(getAgentsBadge(subagents, new Set(["main", "elsewhere"])), { count: 3, running: false });
  assert.deepEqual(getAgentsBadge(subagents, new Set(["b"])), { count: 1, running: true });
  assert.deepEqual(getAgentsBadge(subagents, new Set(["a", "c", "main"])), { count: 2, running: true });
});

test("the Agents strip shows while the main chat holds a non-root member, listing members by creation", () => {
  const main = session("main", "2026-01-01T00:00:00.000Z");
  const later = session("later", "2026-01-03T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: "Later", status: "running",
  });
  const side = session("side", "2026-01-02T00:00:00.000Z", { kind: "side", parentSessionId: "main" });
  const nested = session("nested", "2026-01-04T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "later", profile: "plan", description: "Nested", status: "completed",
  });
  const sessions = [main, later, side, nested];

  // The root and sessions outside the family show no strip.
  assert.equal(getAgentStripMembers(getSessionFamily(sessions, "main"), "main"), null);
  assert.equal(getAgentStripMembers(null, "later"), null);
  assert.equal(getAgentStripMembers(getSessionFamily(sessions, "main"), "elsewhere"), null);
  assert.equal(getAgentStripMembers(getSessionFamily(sessions, "main"), null), null);

  // A subagent, a nested one or a side chat in the main chat: every member, oldest first.
  for (const id of ["later", "side", "nested"]) {
    assert.deepEqual(getAgentStripMembers(getSessionFamily(sessions, id), id)?.map((item) => item.id), ["side", "later", "nested"]);
    // The lock changes nothing there.
    assert.deepEqual(getAgentStripMembers(getSessionFamily(sessions, id), id, true)?.map((item) => item.id), ["side", "later", "nested"]);
  }
});

test("a locked Agents strip shows on the root too, once the family has a member", () => {
  const main = session("main", "2026-01-01T00:00:00.000Z");
  const child = session("child", "2026-01-02T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: "Child", status: "completed",
  });
  const alone = session("alone", "2026-01-03T00:00:00.000Z");
  const sessions = [main, child, alone];

  assert.deepEqual(getAgentStripMembers(getSessionFamily(sessions, "main"), "main", true)?.map((item) => item.id), ["child"]);
  // A session with no member has nothing to list, locked or not.
  assert.equal(getAgentStripMembers(getSessionFamily(sessions, "alone"), "alone", true), null);
  assert.equal(getAgentStripMembers(getSessionFamily(sessions, "main"), "elsewhere", true), null);
});

test("the Agents switcher offers Delete on a side chat and on a subagent whose run settled (#1893)", () => {
  const subagent = (id, status) => session(id, "2026-01-01T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: id, status,
  });
  const none = new Set();

  for (const status of ["completed", "failed", "aborted", "interrupted"]) {
    assert.equal(canDeleteFamilyMember(subagent(status, status), none), true, status);
  }
  // Still part of the parent's turn.
  for (const status of ["starting", "queued", "running"]) {
    assert.equal(canDeleteFamilyMember(subagent(status, status), none), false, status);
  }
  // The running poll lists it before the list's status catches up (a resume).
  assert.equal(canDeleteFamilyMember(subagent("resumed", "completed"), new Set(["resumed"])), false);

  const side = session("side", "2026-01-01T00:00:00.000Z", { kind: "side", parentSessionId: "main" });
  assert.equal(canDeleteFamilyMember(side, none), true);
  assert.equal(canDeleteFamilyMember(side, new Set(["side"])), true);
  // The main agent and a fork are not family members the switcher deletes.
  assert.equal(canDeleteFamilyMember(session("main", "2026-01-01T00:00:00.000Z"), none), false);
  assert.equal(canDeleteFamilyMember(session("fork", "2026-01-01T00:00:00.000Z", { kind: "fork" }), none), false);
});
