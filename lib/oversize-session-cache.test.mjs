import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");
const {
  SM_CACHE_LIMITS,
  invalidateSessionListCache,
  invalidateSessionManagerCache,
  invalidateSessionPathCache,
  openSessionManager,
} = await jiti.import("./session-reader.ts");
const {
  OVERSIZE_CACHE_LIMITS,
  buildOversizeViewVariantKey,
  getCachedOversizeSessionSummary,
  getCachedOversizeSessionView,
  invalidateOversizeSessionCache,
  setCachedOversizeSessionSummary,
  setCachedOversizeSessionView,
} = await jiti.import("./oversize-session-cache.ts");
const { GET: getSessionRoute, PATCH: patchSessionRoute } = await jiti.import("../app/api/sessions/[id]/route.ts");
const { POST: postStatsRoute } = await jiti.import("../app/api/sessions/stats/route.ts");

function at(seconds) {
  return new Date(Date.parse("2026-10-01T00:00:00.000Z") + seconds * 1000).toISOString();
}

function makeUsage(input, output, cacheRead, costTotal) {
  return {
    input,
    output,
    cacheRead,
    cacheWrite: 0,
    totalTokens: input + output + cacheRead,
    cost: { input: costTotal, output: 0, cacheRead: 0, cacheWrite: 0, total: costTotal },
  };
}

function makeLargeSessionLines(id, cwd, padBytes) {
  const header = { type: "session", version: 3, id, timestamp: at(0), cwd };
  const u1 = {
    type: "message",
    id: "u1",
    parentId: null,
    timestamp: at(1),
    message: { role: "user", content: "first prompt", timestamp: Date.parse(at(1)) },
  };
  const a1 = {
    type: "message",
    id: "a1",
    parentId: "u1",
    timestamp: at(10),
    message: {
      role: "assistant",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "warm answer" }],
      usage: makeUsage(100, 50, 30_000, 0.01),
      timestamp: Date.parse(at(10)),
    },
  };
  const u2 = {
    type: "message",
    id: "u2",
    parentId: "a1",
    timestamp: at(400),
    message: { role: "user", content: "follow up", timestamp: Date.parse(at(400)) },
  };
  const a2 = {
    type: "message",
    id: "a2",
    parentId: "u2",
    timestamp: at(410),
    message: {
      role: "assistant",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "miss answer" }],
      usage: makeUsage(30_000, 50, 0, 0.25),
      timestamp: Date.parse(at(410)),
    },
    pad: "x".repeat(padBytes),
  };
  return [header, u1, a1, u2, a2];
}

function setupHarness(t, maxFileBytes = 2048) {
  const root = mkdtempSync(join(tmpdir(), "pi-web-oversize-cache-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");
  const sessionsDir = join(agentDir, "sessions", "--project--");
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });

  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const prevSmLimits = { ...SM_CACHE_LIMITS };
  const prevOversizeLimits = { ...OVERSIZE_CACHE_LIMITS };
  const prevRegistry = globalThis.__piSessions;

  process.env.PI_CODING_AGENT_DIR = agentDir;
  globalThis.__piSessions = new Map();
  SM_CACHE_LIMITS.maxFileBytes = maxFileBytes;
  invalidateSessionListCache();
  invalidateSessionManagerCache();
  invalidateOversizeSessionCache();

  const ids = [];
  t.after(() => {
    Object.assign(SM_CACHE_LIMITS, prevSmLimits);
    Object.assign(OVERSIZE_CACHE_LIMITS, prevOversizeLimits);
    globalThis.__piSessions = prevRegistry;
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    for (const id of ids) invalidateSessionPathCache(id);
    invalidateSessionListCache();
    invalidateSessionManagerCache();
    invalidateOversizeSessionCache();
    rmSync(root, { recursive: true, force: true });
  });

  return { root, agentDir, cwd, sessionsDir, ids };
}

async function getSession(id, query = "tree=summary&deferThinking=1&deferMedia=1&tail=50") {
  const res = await getSessionRoute(
    new Request(`http://localhost/api/sessions/${id}?${query}`, { headers: { host: "localhost" } }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(res.status, 200);
  return res.json();
}

async function postStats(ids) {
  const res = await postStatsRoute(
    new Request("http://localhost/api/sessions/stats", {
      method: "POST",
      headers: { host: "localhost", "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
  );
  assert.equal(res.status, 200);
  return res.json();
}

test("oversize GET /api/sessions/[id] and POST /api/sessions/stats hit derived cache, skip re-open, and reflect appends, renames, notices, and live RPC", async (t) => {
  const { agentDir, cwd, sessionsDir, ids } = setupHarness(t, 2048);
  const id = "oversize-s1";
  ids.push(id);
  const filePath = join(sessionsDir, `${id}.jsonl`);
  const lines = makeLargeSessionLines(id, cwd, 4096);
  writeFileSync(filePath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);

  // openSessionManager itself still refuses to cache the full SessionManager instance.
  const sm1 = openSessionManager(filePath);
  const sm2 = openSessionManager(filePath);
  assert.notStrictEqual(sm1, sm2);

  let openCalls = 0;
  const origOpen = SessionManager.open;
  SessionManager.open = function patchedOpen(...args) {
    openCalls += 1;
    return origOpen.apply(this, args);
  };
  t.after(() => {
    SessionManager.open = origOpen;
  });

  // 1. Cold miss opens SessionManager once and populates both derived view and summary caches.
  const firstBody = await getSession(id);
  assert.equal(openCalls, 1);

  // 2. Warm hit returns identical JSON body without calling SessionManager.open again.
  const secondBody = await getSession(id);
  assert.equal(openCalls, 1);
  assert.deepEqual(secondBody, firstBody);

  // 3. POST /api/sessions/stats reuses the summary warmed by GET /api/sessions/[id], and repeats hit cache too.
  const stats1 = await postStats([id]);
  const stats2 = await postStats([id]);
  assert.equal(openCalls, 1);
  assert.deepEqual(stats2, stats1);
  assert.equal(stats1.stats[id].tokens.input, 30100);
  assert.equal(stats1.stats[id].tokens.cacheRead, 30_000);

  // 4. Enabling notices.cacheMisses in settings.json without touching the session file misses and attaches notice.
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ notices: { cacheMisses: true } }));
  const noticedBody = await getSession(id);
  assert.equal(openCalls, 2);
  assert.notEqual(noticedBody.snapshotRevision, firstBody.snapshotRevision);
  assert.ok(noticedBody.context.messages.some((msg) => Array.isArray(msg.transcriptNotices) && msg.transcriptNotices.length > 0));
  // Repeat request with the same notices setting hits cache again.
  const noticedBody2 = await getSession(id);
  assert.equal(openCalls, 2);
  assert.deepEqual(noticedBody2, noticedBody);

  // 5. External append invalidates both derived view and summary cache.
  const u3 = {
    type: "message",
    id: "u3",
    parentId: "a2",
    timestamp: at(450),
    message: { role: "user", content: "appended prompt", timestamp: Date.parse(at(450)) },
  };
  const a3 = {
    type: "message",
    id: "a3",
    parentId: "u3",
    timestamp: at(480),
    message: {
      role: "assistant",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "appended reply" }],
      usage: makeUsage(500, 100, 0, 0.05),
      timestamp: Date.parse(at(480)),
    },
  };
  appendFileSync(filePath, `${JSON.stringify(u3)}\n${JSON.stringify(a3)}\n`);

  const afterAppend = await getSession(id);
  assert.equal(openCalls, 3);
  assert.notEqual(afterAppend.snapshotRevision, noticedBody.snapshotRevision);
  assert.equal(afterAppend.stats.userMessages, 3);

  const statsAfterAppend = await postStats([id]);
  assert.equal(openCalls, 3);
  assert.equal(statsAfterAppend.stats[id].tokens.total > stats1.stats[id].tokens.total, true);
  assert.equal(statsAfterAppend.stats[id].totalActiveMs > stats1.stats[id].totalActiveMs, true);

  // 6. PATCH rename updates the file on disk and invalidates caches via invalidateSessionManagerCache.
  const patchRes = await patchSessionRoute(
    new Request(`http://localhost/api/sessions/${id}`, {
      method: "PATCH",
      headers: { host: "localhost", "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Renamed Oversize Session" }),
    }),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(patchRes.status, 200);
  const openBeforeRenamedGet = openCalls;
  const renamedBody = await getSession(id);
  assert.equal(openCalls, openBeforeRenamedGet + 1);
  assert.equal(renamedBody.info.name, "Renamed Oversize Session");

  // 7. Standalone POST /api/sessions/stats caches its own cold read and invalidates on append.
  invalidateOversizeSessionCache(filePath);
  const coldStatsRes = await postStats([id]);
  assert.equal(openCalls, openBeforeRenamedGet + 2);
  const warmStatsRes = await postStats([id]);
  assert.equal(openCalls, openBeforeRenamedGet + 2);
  assert.deepEqual(warmStatsRes, coldStatsRes);

  // 8. Live RPC wrapper bypasses disk cache and serves live in-memory state.
  const liveSm = origOpen.call(SessionManager, filePath);
  liveSm.appendSessionInfo("Live In-Memory Name");
  globalThis.__piSessions.set(id, {
    isAlive: () => true,
    evictIfDiskAhead: () => false,
    sessionFile: filePath,
    inner: { sessionId: id, sessionManager: liveSm, modelRuntime: undefined },
  });
  const liveBody = await getSession(id);
  assert.equal(liveBody.info.name, "Live In-Memory Name");
});

test("oversize cache enforces byte budget, variant limit, file count LRU, and skips oversize derived views", (t) => {
  setupHarness(t, 2048);
  OVERSIZE_CACHE_LIMITS.maxViewEntries = 4;
  OVERSIZE_CACHE_LIMITS.maxViewsPerFile = 2;
  OVERSIZE_CACHE_LIMITS.maxViewEntryBytes = 900;
  OVERSIZE_CACHE_LIMITS.maxViewTotalBytes = 1200;
  OVERSIZE_CACHE_LIMITS.maxSummaryEntries = 2;

  const baseMeta = (id) => ({
    header: { type: "session", version: 3, id, timestamp: at(0), cwd: "/p" },
    leafId: "l1",
    entryCount: 1,
    latestEntryId: "l1",
    sessionName: id,
    firstMessage: "hi",
    stats: {
      userMessages: 1,
      assistantMessages: 0,
      toolCalls: 0,
      toolResults: 0,
      totalMessages: 1,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
    },
    totalActiveMs: 0,
    subagent: null,
    side: null,
    toolNames: undefined,
  });

  const smallView = (tag) => ({
    tree: [{ tag }],
    context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false, turnsBefore: 0, thinkingLevel: "off", model: null },
    hasTranscriptNotices: false,
  });

  const k1 = buildOversizeViewVariantKey({
    sessionId: "s1",
    summaryTree: true,
    tail: 50,
    deferThinking: true,
    deferToolResultImages: true,
    noticesKey: "0000",
  });
  const k2 = buildOversizeViewVariantKey({
    sessionId: "s1",
    summaryTree: false,
    tail: 50,
    deferThinking: true,
    deferToolResultImages: true,
    noticesKey: "0000",
  });
  const k3 = buildOversizeViewVariantKey({
    sessionId: "s1",
    summaryTree: true,
    tail: 100,
    deferThinking: true,
    deferToolResultImages: true,
    noticesKey: "0000",
  });

  // Insert a and b within total byte budget.
  assert.equal(setCachedOversizeSessionView("/tmp/a.jsonl", "10:1", k1, baseMeta("a"), smallView("a1")), true);
  assert.equal(setCachedOversizeSessionView("/tmp/b.jsonl", "10:1", k1, baseMeta("b"), smallView("b1")), true);

  // Oversize derived view is skipped and does not evict existing valid entries.
  const hugeView = {
    ...smallView("huge"),
    tree: [{ blob: "z".repeat(700) }],
  };
  assert.equal(setCachedOversizeSessionView("/tmp/huge.jsonl", "10:1", k1, baseMeta("huge"), hugeView), false);
  assert.ok(getCachedOversizeSessionView("/tmp/b.jsonl", "10:1", () => k1));
  assert.ok(getCachedOversizeSessionView("/tmp/a.jsonl", "10:1", () => k1));

  // Byte budget evicts LRU (/tmp/b.jsonl was touched before /tmp/a.jsonl above).
  assert.equal(setCachedOversizeSessionView("/tmp/c.jsonl", "10:1", k1, baseMeta("c"), smallView("c1")), true);
  assert.equal(getCachedOversizeSessionView("/tmp/b.jsonl", "10:1", () => k1), null);
  assert.ok(getCachedOversizeSessionView("/tmp/a.jsonl", "10:1", () => k1));
  assert.ok(getCachedOversizeSessionView("/tmp/c.jsonl", "10:1", () => k1));

  // Entry-count cap also evicts LRU even when byte budget has room.
  OVERSIZE_CACHE_LIMITS.maxViewTotalBytes = 10_000;
  OVERSIZE_CACHE_LIMITS.maxViewEntries = 2;
  assert.equal(setCachedOversizeSessionView("/tmp/d.jsonl", "10:1", k1, baseMeta("d"), smallView("d1")), true);
  assert.equal(getCachedOversizeSessionView("/tmp/a.jsonl", "10:1", () => k1), null);
  assert.ok(getCachedOversizeSessionView("/tmp/c.jsonl", "10:1", () => k1));
  assert.ok(getCachedOversizeSessionView("/tmp/d.jsonl", "10:1", () => k1));

  // Per-file variant cap (maxViewsPerFile = 2) keeps newest 2 variants.
  assert.equal(setCachedOversizeSessionView("/tmp/c.jsonl", "10:1", k2, baseMeta("c"), smallView("c2")), true);
  assert.equal(setCachedOversizeSessionView("/tmp/c.jsonl", "10:1", k3, baseMeta("c"), smallView("c3")), true);
  assert.equal(getCachedOversizeSessionView("/tmp/c.jsonl", "10:1", () => k1), null);
  assert.ok(getCachedOversizeSessionView("/tmp/c.jsonl", "10:1", () => k2));
  assert.ok(getCachedOversizeSessionView("/tmp/c.jsonl", "10:1", () => k3));

  // Summary LRU cap (maxSummaryEntries = 2).
  const s = (cost) => ({ tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 }, cost, toolCalls: 0, totalActiveMs: 0 });
  setCachedOversizeSessionSummary("/tmp/s1.jsonl", "1:1", s(1));
  setCachedOversizeSessionSummary("/tmp/s2.jsonl", "1:1", s(2));
  assert.equal(getCachedOversizeSessionSummary("/tmp/s1.jsonl", "1:1")?.cost, 1);
  setCachedOversizeSessionSummary("/tmp/s3.jsonl", "1:1", s(3));
  assert.equal(getCachedOversizeSessionSummary("/tmp/s2.jsonl", "1:1"), null);
  assert.equal(getCachedOversizeSessionSummary("/tmp/s1.jsonl", "1:1")?.cost, 1);
  assert.equal(getCachedOversizeSessionSummary("/tmp/s3.jsonl", "1:1")?.cost, 3);
});
