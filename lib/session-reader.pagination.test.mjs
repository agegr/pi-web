// Pagination at the data boundary: a linear session (no branching) degrades into
// a single chain whose depth equals its entry count. The old full-forest read
// transferred the full history and was the trigger for #509 (Maximum call stack
// size exceeded) and #555. Slicing bounds conversion and transfer to O(tail).
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { sliceActiveBranch, buildSessionContext, branchHolds, getSessionSettings } = await jiti.import("./session-reader.ts");
const { computeSessionStats } = await jiti.import("./session-stats.ts");
const { getTurnAnchors } = await jiti.import("./message-display.ts");

// Build a linear chain of n entries: e0 -> e1 -> ... -> e(n-1).
function linearChain(n) {
  const entries = [];
  for (let i = 0; i < n; i++) {
    entries.push({
      id: `e${i}`,
      parentId: i === 0 ? null : `e${i - 1}`,
      type: "message",
      timestamp: new Date(1000 + i * 1000).toISOString(),
      message: { role: i % 2 === 0 ? "user" : "assistant", content: `msg ${i}` },
    });
  }
  return entries;
}

test("sliceActiveBranch returns the most-recent `tail` ancestors, in time order", () => {
  const entries = linearChain(100);
  const sliced = sliceActiveBranch(entries, "e99", 50);
  assert.equal(sliced.length, 50);
  assert.equal(sliced[0].id, "e50");
  assert.equal(sliced[sliced.length - 1].id, "e99");
});

test("sliceActiveBranch walks from leaf back toward root, not forward", () => {
  const entries = linearChain(10);
  const sliced = sliceActiveBranch(entries, "e5", 3);
  assert.deepEqual(sliced.map((e) => e.id), ["e3", "e4", "e5"]);
});

test("sliceActiveBranch defaults to the last entry when leafId is null", () => {
  const entries = linearChain(7);
  const sliced = sliceActiveBranch(entries, null, 3);
  assert.deepEqual(sliced.map((e) => e.id), ["e4", "e5", "e6"]);
});

test("deep linear chain (5000 entries) slices without overflowing the stack", () => {
  const entries = linearChain(5000);
  // The recursion that #509 hit lived in any path-walk over the full chain.
  // An iterative slice over 5000 entries must not throw Maximum call stack size.
  const sliced = sliceActiveBranch(entries, "e4999", 50);
  assert.equal(sliced.length, 50);
  assert.equal(sliced[sliced.length - 1].id, "e4999");
});

test("buildSessionContext with tail returns only the tail window", () => {
  const entries = linearChain(300);
  const ctx = buildSessionContext(entries, "e299", { tail: 50 });
  assert.equal(ctx.messages.length, 50);
  assert.equal(ctx.entryIds.length, 50);
  assert.equal(ctx.entryIds[0], "e250");
  assert.equal(ctx.entryIds[ctx.entryIds.length - 1], "e299");
  assert.equal(ctx.hasMore, true);
});

test("buildSessionContext without tail still returns the full chain", () => {
  const entries = linearChain(20);
  const ctx = buildSessionContext(entries, "e19");
  assert.equal(ctx.messages.length, 20);
});

test("buildSessionContext excludeLeaf pages upward without duplicating `before`", () => {
  // User path: client has [e48..e52], requests the page before e48 (older).
  // excludeLeaf must start from e47's parent so e48 is NOT re-fetched.
  const entries = linearChain(100);
  const page1 = buildSessionContext(entries, "e52", { tail: 5 }).entryIds;
  assert.deepEqual(page1, ["e48", "e49", "e50", "e51", "e52"]);
  const oldest = page1[0]; // e48
  const page2 = buildSessionContext(entries, oldest, { tail: 5, excludeLeaf: true }).entryIds;
  assert.equal(page2[page2.length - 1], "e47");
  assert.ok(!page2.includes(oldest), "page2 must not duplicate the `before` boundary");
  // Adjacent pages share no id -> prepending never double-renders.
  assert.ok(page1.every((id) => !page2.includes(id)));
});

test("pagination stops before the root instead of returning it again", () => {
  const entries = linearChain(3);
  const page = buildSessionContext(entries, "e0", { tail: 5, excludeLeaf: true });
  assert.deepEqual(page.entryIds, []);
  assert.equal(page.hasMore, false);
});

test("pagination preserves chronological order across compaction", () => {
  const entries = [
    { id: "u1", parentId: null, type: "message", timestamp: "t1", message: { role: "user", content: "old" } },
    { id: "a1", parentId: "u1", type: "message", timestamp: "t2", message: { role: "assistant", content: "answer" } },
    { id: "u2", parentId: "a1", type: "message", timestamp: "t3", message: { role: "user", content: "kept" } },
    { id: "compact", parentId: "u2", type: "compaction", timestamp: "t4", summary: "summary", firstKeptEntryId: "u2", tokensBefore: 10 },
    { id: "u3", parentId: "compact", type: "message", timestamp: "t5", message: { role: "user", content: "new" } },
  ];
  const page1 = buildSessionContext(entries, "u3", { tail: 3 });
  assert.deepEqual(page1.entryIds, ["u2", "compact", "u3"]);
  assert.equal(page1.oldestEntryId, "u2");
  const page2 = buildSessionContext(entries, page1.oldestEntryId, { tail: 3, excludeLeaf: true });
  assert.deepEqual(page2.entryIds, ["u1", "a1"]);
  assert.ok(page2.entryIds.every((id) => !page1.entryIds.includes(id)));
});

test("pagination loses no history when compaction kept entries fall outside the page", () => {
  const entries = linearChain(20);
  entries[8].parentId = "compact1";
  entries[18].parentId = "compact2";
  for (const [id, parentId, firstKeptEntryId] of [
    ["compact1", "e7", "e2"],
    ["compact2", "e17", "e12"],
  ]) {
    entries.splice(entries.findIndex((entry) => entry.id === parentId) + 1, 0, {
      id, parentId, firstKeptEntryId, type: "compaction",
      timestamp: new Date(30000).toISOString(), summary: id, tokensBefore: 100,
    });
  }

  for (const tail of [1, 3, 5, 50]) {
    let page = buildSessionContext(entries, "e19", { tail });
    let ids = [...page.entryIds];
    while (page.hasMore) {
      const cursor = page.oldestEntryId;
      page = buildSessionContext(entries, cursor, { tail, excludeLeaf: true });
      assert.notEqual(page.oldestEntryId, cursor);
      assert.ok(page.entryIds.length <= tail);
      assert.equal(page.messages.length, page.entryIds.length);
      ids = [...page.entryIds, ...ids];
    }
    assert.deepEqual(ids, entries.map((entry) => entry.id), `tail=${tail}`);
  }
});

test("tail pagination preserves settings from earlier entries", () => {
  const entries = linearChain(60);
  entries[0].parentId = "model";
  entries.unshift(
    { id: "thinking", parentId: null, type: "thinking_level_change", timestamp: new Date(0).toISOString(), thinkingLevel: "high" },
    { id: "model", parentId: "thinking", type: "model_change", timestamp: new Date(1).toISOString(), provider: "test", modelId: "full-context-model" },
  );
  const context = buildSessionContext(entries, "e59", { tail: 50 });
  assert.equal(context.thinkingLevel, "high");
  assert.deepEqual(context.model, { provider: "test", modelId: "full-context-model" });
});

test("a page `through` a search hit reaches it however far up, then counts `tail` from it", () => {
  const entries = linearChain(3000);
  const loaded = buildSessionContext(entries, "e2999", { tail: 50 });
  // Without `through` the next page stops far short of an early entry.
  assert.ok(!buildSessionContext(entries, loaded.oldestEntryId, { tail: 50, excludeLeaf: true }).entryIds.includes("e10"));
  const page = buildSessionContext(entries, loaded.oldestEntryId, { tail: 5, excludeLeaf: true, through: "e10" });
  assert.equal(page.entryIds[0], "e6");
  assert.equal(page.entryIds.at(-1), "e2949");
  assert.equal(page.messages.length, page.entryIds.length);
  assert.equal(page.hasMore, true);
  assert.equal(page.oldestEntryId, "e6");
});

test("branchHolds tells a search hit on the branch from one on another", () => {
  const entries = linearChain(10);
  entries.push({ id: "side", parentId: "e4", type: "message", timestamp: new Date(1).toISOString(), message: { role: "user", content: "other branch" } });
  assert.equal(branchHolds(entries, "e9", "e0"), true);
  assert.equal(branchHolds(entries, "e9", "e9"), true);
  assert.equal(branchHolds(entries, "e9", "side"), false);
  assert.equal(branchHolds(entries, "side", "e9"), false);
  assert.equal(branchHolds(entries, "e9", "missing"), false);
});

test("buildSessionContext accepts a large tail and returns the whole chain", () => {
  const entries = linearChain(5000);
  const ctx = buildSessionContext(entries, "e4999", { tail: 5000 });
  assert.equal(ctx.messages.length, 5000);
  // The 1000 cap is the routes' (Math.min(rawTail, 1000)), not buildSessionContext's.
});

test("real sessions may store assistant content as a string (deferThinking guard)", () => {
  // Regression for the long-session 500: entryToUiMessage calls content.map in
  // the deferThinking branch, but real assistant content can be a plain string.
  const entries = [
    { id: "u1", parentId: null, type: "message", timestamp: new Date(1).toISOString(),
      message: { role: "user", content: "hi" } },
    { id: "a1", parentId: "u1", type: "message", timestamp: new Date(2).toISOString(),
      message: { role: "assistant", content: "a string reply, not a block array" } },
  ];
  const ctx = buildSessionContext(entries, "a1", { deferThinking: true, tail: 50 });
  assert.equal(ctx.messages.length, 2);
  assert.deepEqual(ctx.messages[1].content, [{ type: "text", text: "a string reply, not a block array" }]);
});

test("session stats cover the full file independently of the displayed tail", () => {
  const entries = linearChain(100);
  entries[1].message.content = [{ type: "toolCall" }];
  entries[1].message.usage = {
    input: 1,
    output: 2,
    cacheRead: 3,
    cacheWrite: 4,
    cost: { total: 0.5 },
  };
  entries.push({
    id: "compact",
    parentId: "e99",
    type: "compaction",
    timestamp: new Date(200000).toISOString(),
    summary: "summary",
    firstKeptEntryId: "e90",
    tokensBefore: 10,
    usage: {
      input: 10,
      output: 20,
      cacheRead: 30,
      cacheWrite: 40,
      cost: { total: 1.5 },
    },
  });

  assert.deepEqual(computeSessionStats(entries), {
    userMessages: 50,
    assistantMessages: 50,
    toolCalls: 1,
    toolResults: 0,
    totalMessages: 100,
    tokens: { input: 11, output: 22, cacheRead: 33, cacheWrite: 44, total: 110 },
    cost: 2,
  });
});

// ── 2026-09-03: tail counts VISIBLE messages, not raw entries ──────────────
// Agent-heavy sessions: 1 user question → dozens of assistant+toolResult
// entries. Old raw-entry counting pushed user questions out of the window
// (real case: 15 user / 562 entries, only 1 user visible in a 50-entry page).

function agentHeavyChain(turns) {
  // Per turn: user → assistant(tool_call) → toolResult → assistant(final)
  const entries = [];
  let i = 0;
  const push = (type, message) => {
    entries.push({
      id: `e${i}`,
      parentId: i === 0 ? null : `e${i - 1}`,
      type,
      timestamp: new Date(1000 + i * 1000).toISOString(),
      ...(message !== undefined ? { message } : {}),
    });
    i++;
  };
  for (let t = 0; t < turns; t++) {
    push("message", { role: "user", content: `q${t}` });
    push("message", { role: "assistant", content: [{ type: "tool_call", id: `tc${t}`, name: "bash", arguments: {} }] });
    push("message", { role: "toolResult", content: [{ type: "tool_result", toolUseId: `tc${t}`, output: "ok" }] });
    push("message", { role: "assistant", content: `a${t}` });
  }
  return entries;
}

test("sliceActiveBranch: tail counts visible messages — toolResults ride along free", () => {
  const entries = agentHeavyChain(30); // 120 raw entries, 30 user + 60 assistant visible
  const sliced = sliceActiveBranch(entries, entries[entries.length - 1].id, 10);
  const visible = sliced.filter(
    (e) => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"),
  );
  assert.equal(visible.length, 10);
  // Window must end at the newest entry and include the newest user question…
  assert.equal(sliced[sliced.length - 1].id, entries[entries.length - 1].id);
  const users = sliced.filter((e) => e.type === "message" && e.message.role === "user");
  assert.equal(users.length, 3); // 10 visible = 2.5 turns → 3 user questions in window
  // …while raw-entry counting would have shown 50 entries ≈ 1 user question.
});

test("sliceActiveBranch: compaction divider counts as visible, custom/meta do not", () => {
  const entries = [
    { id: "e0", parentId: null, type: "session", timestamp: new Date(0).toISOString() },
    { id: "e1", parentId: "e0", type: "compaction", timestamp: new Date(1).toISOString() },
    { id: "e2", parentId: "e1", type: "custom", timestamp: new Date(2).toISOString() },
    { id: "e3", parentId: "e2", type: "message", timestamp: new Date(3).toISOString(), message: { role: "user", content: "q" } },
    { id: "e4", parentId: "e3", type: "message", timestamp: new Date(4).toISOString(), message: { role: "assistant", content: "a" } },
    { id: "e5", parentId: "e4", type: "message", timestamp: new Date(5).toISOString(), message: { role: "toolResult", content: [] } },
    { id: "e6", parentId: "e5", type: "message", timestamp: new Date(6).toISOString(), message: { role: "assistant", content: "a2" } },
  ];
  const sliced = sliceActiveBranch(entries, "e6", 3);
  // 3 visible = assistant(a2) + assistant(a) + user(q); toolResult e5 rides free.
  assert.deepEqual(sliced.map((e) => e.id), ["e3", "e4", "e5", "e6"]);
  // tail=2 reaches back across the compaction divider instead of stopping at raw count.
  const sliced2 = sliceActiveBranch(entries, "e6", 4);
  assert.deepEqual(sliced2.map((e) => e.id), ["e1", "e2", "e3", "e4", "e5", "e6"]);
});

test("sliceActiveBranch: a span of tool traffic with no visible anchors hits the raw cap", () => {
  // One visible assistant message at the leaf, preceded by 1000 toolResult-only entries.
  const entries = [];
  for (let i = 0; i < 1001; i++) {
    entries.push({
      id: `e${i}`,
      parentId: i === 0 ? null : `e${i - 1}`,
      type: "message",
      timestamp: new Date(1000 + i).toISOString(),
      message: i === 1000 ? { role: "assistant", content: "done" } : { role: "toolResult", content: [] },
    });
  }
  const sliced = sliceActiveBranch(entries, "e1000", 50);
  // tail=50 → raw cap max(200, 300) = 300; the page must not return all 1001 entries.
  assert.equal(sliced.length, 300);
  assert.equal(sliced[sliced.length - 1].id, "e1000");
});

test("buildSessionContext hasMore stays true when the visible window truncates", () => {
  const entries = agentHeavyChain(30);
  const ctx = buildSessionContext(entries, entries[entries.length - 1].id, { tail: 10 });
  assert.equal(ctx.hasMore, true);
  // Second page from the oldest loaded entry (excludeLeaf semantics) must not
  // duplicate it and must surface the next-older user question.
  const oldest = ctx.entryIds[0];
  const page2 = buildSessionContext(entries, oldest, { tail: 10, excludeLeaf: true });
  assert.ok(!page2.entryIds.includes(oldest));
  const users2 = page2.messages.filter((m) => m.role === "user");
  assert.ok(users2.length >= 2);
});

test("buildSessionContext turnsBefore numbers each page's turns from the session's first (#791)", () => {
  const entries = agentHeavyChain(30);
  let ctx = buildSessionContext(entries, entries[entries.length - 1].id, { tail: 10 });
  const countUsers = (page) => page.messages.filter((m) => m.role === "user").length;
  let loadedTurns = countUsers(ctx);
  assert.equal(ctx.turnsBefore + loadedTurns, 30);
  while (ctx.hasMore) {
    ctx = buildSessionContext(entries, ctx.oldestEntryId, { tail: 10, excludeLeaf: true });
    loadedTurns += countUsers(ctx);
    assert.equal(ctx.turnsBefore + loadedTurns, 30);
  }
  assert.equal(ctx.turnsBefore, 0);
  const whole = buildSessionContext(entries, entries[entries.length - 1].id);
  assert.equal(whole.turnsBefore, 0);
});

test("buildSessionContext turnsBefore counts the chat's turn anchors on the active branch only", () => {
  const at = (n) => new Date(1000 + n).toISOString();
  const entry = (id, parentId, fields) => ({ id, parentId, timestamp: at(Number(id.slice(1))), ...fields });
  const msg = (role, content = "x") => ({ type: "message", message: { role, content } });
  const entries = [
    entry("e0", null, msg("system")),
    entry("e1", "e0", msg("user")), // 1
    entry("e2", "e1", msg("assistant")),
    entry("e3", "e2", { type: "compaction", summary: "s", firstKeptEntryId: "e2", tokensBefore: 10 }), // 2
    entry("e4", "e3", { type: "custom_message", customType: "pi-web:subagent-notification", content: "done", display: true }), // 3
    entry("e5", "e4", { type: "custom_message", customType: "pi-web:subagent-notification", content: "hidden", display: false }),
    entry("e6", "e5", { type: "custom_message", customType: "note", content: "shown", display: true }),
    entry("e7", "e6", { type: "branch_summary", summary: "elsewhere", fromId: "e6" }), // 4
    entry("e8", "e7", { type: "branch_summary", summary: "", fromId: "e7" }),
    entry("e9", "e8", msg("toolResult", [])),
    // Another branch off e9: its user message is not on the active branch.
    entry("e10", "e9", msg("user")),
    entry("e11", "e9", msg("assistant")),
    entry("e12", "e11", msg("user")),
    entry("e13", "e12", msg("assistant")),
  ];
  const ctx = buildSessionContext(entries, "e13", { tail: 2 });
  assert.deepEqual(ctx.entryIds, ["e12", "e13"]);
  assert.equal(ctx.hasMore, true);
  assert.equal(ctx.turnsBefore, 4);
});

function extensionTurnChain() {
  const entry = (n, fields) => ({ id: `e${n}`, parentId: n === 0 ? null : `e${n - 1}`, timestamp: new Date(1000 + n).toISOString(), ...fields });
  const msg = (message) => ({ type: "message", message });
  const reply = (stopReason) => msg({ role: "assistant", content: [{ type: "text", text: "a" }], stopReason });
  const ext = (customType, display) => ({ type: "custom_message", customType, content: "x", display });
  return [
    entry(0, msg({ role: "user", content: "q1" })), // 1
    entry(1, reply("stop")),
    entry(2, ext("pi-background-bash:completion", true)), // 2: opened the run below
    entry(3, ext("pi-background-bash:wakeup", false)),
    entry(4, reply("stop")),
    entry(5, msg({ role: "user", content: "q2" })), // 3
    entry(6, reply("stop")),
    entry(7, ext("pi-background-bash:wakeup", false)), // 4
    entry(8, reply("stop")),
    entry(9, msg({ role: "user", content: "q3" })), // 5
    entry(10, reply("stop")),
  ];
}

test("buildSessionContext turnsBefore counts the turns an extension message opened, as the chat groups them", () => {
  const entries = extensionTurnChain();
  let ctx = buildSessionContext(entries, "e10", { tail: 2 });
  assert.deepEqual(ctx.entryIds, ["e9", "e10"]);
  assert.equal(ctx.turnsBefore, 4);
  let window = ctx.messages;
  const loadedTurns = () => getTurnAnchors(window).filter(Boolean).length;
  assert.equal(ctx.turnsBefore + loadedTurns(), 5);
  while (ctx.hasMore) {
    ctx = buildSessionContext(entries, ctx.oldestEntryId, { tail: 2, excludeLeaf: true });
    window = [...ctx.messages, ...window];
    assert.equal(ctx.turnsBefore + loadedTurns(), 5);
  }
});

test("buildSessionContext turnsBefore counts a turn whose opening message starts the page", () => {
  // The raw-entry cap cuts the page inside the extension's messages: the chat sees no
  // answer above them, so that turn is the page's leading segment and counts above it.
  const entries = [
    { id: "u", parentId: null, timestamp: new Date(1000).toISOString(), type: "message", message: { role: "user", content: "q" } },
    { id: "a", parentId: "u", timestamp: new Date(1001).toISOString(), type: "message", message: { role: "assistant", content: [], stopReason: "stop" } },
  ];
  for (let i = 0; i < 250; i++) {
    entries.push({ id: `c${i}`, parentId: entries.at(-1).id, timestamp: new Date(2000 + i).toISOString(), type: "custom_message", customType: "timer", content: "tick", display: true });
  }
  entries.push({ id: "r", parentId: "c249", timestamp: new Date(3000).toISOString(), type: "message", message: { role: "assistant", content: [], stopReason: "stop" } });
  const ctx = buildSessionContext(entries, "r", { tail: 2 });
  assert.equal(ctx.messages[0].role, "custom");
  assert.equal(ctx.hasMore, true);
  assert.equal(getTurnAnchors(ctx.messages).filter(Boolean).length, 0);
  assert.equal(ctx.turnsBefore, 2);
});

test("history and older pages omit signatures independently of thinking deferral", () => {
  const reasoning = "Full reasoning with multiple details. ".repeat(20);
  const signature = JSON.stringify({ type: "reasoning", id: "rs_1", encrypted_content: "opaque-state" });
  const entries = linearChain(4);
  entries[1].message.content = [
    { type: "thinking", thinking: reasoning, thinkingSignature: signature },
    { type: "text", text: "answer", textSignature: "msg_1" },
  ];
  entries[3].message.content = [{ type: "thinking", thinking: "", thinkingSignature: signature }];
  const original = JSON.stringify(entries);
  for (const deferThinking of [false, true]) {
    const recent = buildSessionContext(entries, "e3", { tail: 2, deferThinking });
    const older = buildSessionContext(entries, recent.oldestEntryId, { tail: 2, excludeLeaf: true, deferThinking });
    assert.deepEqual(recent.entryIds, ["e2", "e3"]);
    assert.deepEqual(older.entryIds, ["e0", "e1"]);
    assert.deepEqual(recent.messages[1].content, [{ type: "thinking", thinking: "" }]);
    assert.equal(Object.hasOwn(older.messages[1].content[0], "thinkingSignature"), false);
    assert.deepEqual(older.messages[1].content[1], { type: "text", text: "answer" });
    assert.equal(Boolean(older.messages[1].content[0].deferred), deferThinking);
    if (!deferThinking) assert.equal(older.messages[1].content[0].thinking, reasoning);
  }
  assert.equal(JSON.stringify(entries), original);
});

test("buildSessionContext leaves out a blank prompt and its empty reply, and numbers turns without them (#2222)", () => {
  // What pi-context-view's `/context` probe writes between two turns.
  const messages = [
    { role: "user", content: "q1" },
    { role: "assistant", content: [{ type: "text", text: "a1" }], stopReason: "stop" },
    { role: "user", content: [] },
    { role: "assistant", content: [], stopReason: "stop" },
    { role: "user", content: "q2" },
    { role: "assistant", content: [{ type: "text", text: "a2" }], stopReason: "stop" },
  ];
  const entries = messages.map((message, n) => ({
    id: `e${n}`, parentId: n === 0 ? null : `e${n - 1}`, type: "message", timestamp: new Date(1000 + n).toISOString(), message,
  }));
  assert.deepEqual(buildSessionContext(entries).entryIds, ["e0", "e1", "e4", "e5"]);

  // Every page size, one that would cut between the two included.
  for (const tail of [1, 2, 3, 4, 5, 6]) {
    let ctx = buildSessionContext(entries, "e5", { tail });
    let ids = ctx.entryIds;
    let window = ctx.messages;
    const lastTurn = () => ctx.turnsBefore + getTurnAnchors(window).filter(Boolean).length;
    assert.equal(lastTurn(), 2, `tail ${tail}`);
    while (ctx.hasMore) {
      ctx = buildSessionContext(entries, ctx.oldestEntryId, { tail, excludeLeaf: true });
      ids = [...ctx.entryIds, ...ids];
      window = [...ctx.messages, ...window];
      assert.equal(lastTurn(), 2, `tail ${tail}`);
    }
    assert.deepEqual(ids, ["e0", "e1", "e4", "e5"], `tail ${tail}`);
  }
});

/** A long session of every shape the turn count weighs: prompts, blank exchanges, extension runs, compactions. */
function mixedSession(turns) {
  const entries = [];
  const add = (fields) => entries.push({ id: `m${entries.length}`, parentId: entries.at(-1)?.id ?? null, timestamp: new Date(1000 + entries.length).toISOString(), ...fields });
  const msg = (message) => add({ type: "message", message });
  const reply = (stopReason, content = [{ type: "text", text: "a" }]) => msg({ role: "assistant", content, stopReason, provider: "p", model: `m${entries.length}` });
  add({ type: "model_change", provider: "test", modelId: "first" });
  add({ type: "thinking_level_change", thinkingLevel: "high" });
  for (let turn = 0; turn < turns; turn++) {
    switch (turn % 5) {
      case 0: msg({ role: "user", content: `q${turn}` }); reply("toolUse"); msg({ role: "toolResult", toolCallId: "c", content: [] }); reply("stop"); break;
      case 1: msg({ role: "user", content: "" }); reply("stop", []); break; // a blank exchange
      case 2: add({ type: "custom_message", customType: "bg:done", content: "x", display: true }); add({ type: "custom_message", customType: "bg:wake", content: "x", display: false }); reply("stop"); break;
      case 3: add({ type: "compaction", summary: "s", firstKeptEntryId: entries.at(-1).id, tokensBefore: 10 }); break;
      case 4: msg({ role: "user", content: `q${turn}` }); reply("length"); add({ type: "custom_message", customType: "note", content: "x", display: true }); reply("stop"); break;
    }
  }
  return entries;
}

function countingLookup(entries) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const lookup = (id) => {
    lookup.calls++;
    return byId.get(id);
  };
  lookup.calls = 0;
  return lookup;
}

test("turnsBefore read again after appends counts on from a prompt it counted, not from the root", () => {
  const entries = mixedSession(2000);
  const getEntry = countingLookup(entries);
  // Each page against fresh objects (nothing kept from before) is the count from the root.
  const fromRoot = (leafId, options) => buildSessionContext(structuredClone(entries), leafId, options).turnsBefore;

  const first = buildSessionContext(entries, entries.at(-41).id, { tail: 20, getEntry });
  assert.equal(first.turnsBefore, fromRoot(entries.at(-41).id, { tail: 20 }));
  assert.ok(getEntry.calls > entries.length * 0.9, "the first read walks the branch once");

  // A run appends and its end reads the newest window again: the walk stops at the nearest prompt above the page.
  for (const leaf of entries.slice(-40)) {
    getEntry.calls = 0;
    const page = buildSessionContext(entries, leaf.id, { tail: 20, getEntry });
    assert.equal(page.turnsBefore, fromRoot(leaf.id, { tail: 20 }));
    assert.ok(getEntry.calls < 200, `${getEntry.calls} lookups for one page`);
  }

  // Older pages, down to the root.
  let ctx = buildSessionContext(entries, entries.at(-1).id, { tail: 20, getEntry });
  let pages = 0;
  while (ctx.hasMore) {
    const before = ctx.oldestEntryId;
    ctx = buildSessionContext(entries, before, { tail: 20, excludeLeaf: true, getEntry });
    if (pages++ % 25 === 0) assert.equal(ctx.turnsBefore, fromRoot(before, { tail: 20, excludeLeaf: true }));
  }
  assert.equal(ctx.turnsBefore, 0);
});

test("the settings of a branch read again after appends stop at the leaf read before", () => {
  const entries = mixedSession(500);
  // The reference: the nearest of each on the whole branch, as pi's own projection reads them.
  const reference = (leafIndex) => {
    const branch = entries.slice(0, leafIndex + 1).reverse();
    const thinking = branch.find((entry) => entry.type === "thinking_level_change");
    const change = branch.find((entry) => entry.type === "model_change");
    return { thinkingLevel: thinking?.thinkingLevel ?? "off", model: change ? { provider: change.provider, modelId: change.modelId } : null };
  };
  const getEntry = countingLookup(entries);
  assert.deepEqual(getSessionSettings(entries, entries.at(-200).id, getEntry), reference(entries.length - 200));
  for (let index = entries.length - 199; index < entries.length; index++) {
    getEntry.calls = 0;
    assert.deepEqual(getSessionSettings(entries, entries[index].id, getEntry), reference(index));
    assert.ok(getEntry.calls <= 3, `${getEntry.calls} lookups`);
  }

  // Without a model change the latest reply's model stands in, as before.
  const replies = mixedSession(30).slice(2).map((entry, index) => (index === 0 ? { ...entry, parentId: null } : entry));
  const last = replies.findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
  assert.deepEqual(getSessionSettings(replies, replies.at(-1).id), { thinkingLevel: "off", model: { provider: "p", modelId: last.message.model } });
  assert.deepEqual(getSessionSettings(replies, null), { thinkingLevel: "off", model: null });
  assert.deepEqual(getSessionSettings(replies, "missing"), { thinkingLevel: "off", model: null });
});
