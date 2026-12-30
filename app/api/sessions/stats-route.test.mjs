import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { POST: sessionStatsRoute } = await jiti.import("./stats/route.ts");
const { MAX_SESSION_STATS_IDS, SESSION_STATS_BATCH_SIZE } = await jiti.import("../../../lib/session-stats.ts");
const { getSessionSettings, invalidateSessionListCache, invalidateSessionManagerCache, invalidateSessionPathCache, openSessionManager } = await jiti.import("../../../lib/session-reader.ts");
const { computeSessionStats } = await jiti.import("../../../lib/session-stats.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

const JSON_HEADERS = { host: "localhost", "Content-Type": "application/json" };
const START = Date.parse("2026-10-01T00:00:00.000Z");

function post(body, headers = JSON_HEADERS) {
  return sessionStatsRoute(new Request("http://localhost/api/sessions/stats", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
}

function at(seconds) {
  return new Date(START + seconds * 1000).toISOString();
}

function usage(input, output, cost) {
  return { input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } };
}

function exchange(id, parentId, startSecond, { input, output, cost }) {
  return [
    { type: "message", id: `${id}-u`, parentId, timestamp: at(startSecond), message: { role: "user", content: "go", timestamp: START + startSecond * 1000 } },
    {
      type: "message", id: `${id}-a`, parentId: `${id}-u`, timestamp: at(startSecond + 30),
      message: { role: "assistant", content: [{ type: "toolCall", id: `${id}-t`, name: "read", arguments: {} }], usage: usage(input, output, cost), timestamp: START + (startSecond + 30) * 1000 },
    },
  ];
}

async function writeSession(sessionsDir, id, lines) {
  const path = join(sessionsDir, `${id}.jsonl`);
  const header = { type: "session", version: 3, id, timestamp: at(0), cwd: "/work/alpha" };
  await writeFile(path, `${[header, ...lines].map((line) => JSON.stringify(line)).join("\n")}\n`);
  return path;
}

async function scratchAgentDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-stats-route-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousRegistry = globalThis.__piSessions;
  process.env.PI_CODING_AGENT_DIR = dir;
  globalThis.__piSessions = new Map();
  invalidateSessionListCache();
  const ids = [];
  t.after(async () => {
    globalThis.__piSessions = previousRegistry;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    for (const id of ids) invalidateSessionPathCache(id);
    invalidateSessionListCache();
    await rm(dir, { recursive: true, force: true });
  });
  const sessionsDir = join(dir, "sessions", "--work-alpha--");
  await mkdir(sessionsDir, { recursive: true });
  return { sessionsDir, ids };
}

test("answers each session's tokens, cost, tool calls and active time, leaving out unknown ids", async (t) => {
  const { sessionsDir, ids } = await scratchAgentDir(t);
  ids.push("stats-main", "stats-child");
  await writeSession(sessionsDir, "stats-main", exchange("m", null, 0, { input: 1000, output: 200, cost: 0.02 }));
  const childPath = await writeSession(sessionsDir, "stats-child", exchange("c", null, 0, { input: 300, output: 50, cost: 0.004 }));

  const res = await post({ ids: ["stats-main", "stats-child", "stats-missing"] });
  assert.equal(res.status, 200);
  const { stats } = await res.json();
  assert.deepEqual(Object.keys(stats).sort(), ["stats-child", "stats-main"]);
  assert.deepEqual(stats["stats-main"].tokens, { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, total: 1200 });
  assert.equal(stats["stats-main"].cost, 0.02);
  assert.equal(stats["stats-main"].toolCalls, 1);
  assert.equal(stats["stats-main"].totalActiveMs, 30_000);
  assert.equal(stats["stats-child"].tokens.total, 350);

  // A later run's entries show up in the next poll.
  const more = exchange("c2", "c-a", 100, { input: 100, output: 10, cost: 0.001 });
  await appendFile(childPath, `${more.map((line) => JSON.stringify(line)).join("\n")}\n`);
  const again = await (await post({ ids: ["stats-child"] })).json();
  assert.equal(again.stats["stats-child"].tokens.total, 460);
  assert.equal(again.stats["stats-child"].toolCalls, 2);
  assert.equal(again.stats["stats-child"].totalActiveMs, 60_000);
});

test("returns recorded model and thinking changes, including a run before its first response", async (t) => {
  const { sessionsDir, ids } = await scratchAgentDir(t);
  ids.push("stats-settings", "stats-legacy", "stats-empty");
  const path = await writeSession(sessionsDir, "stats-settings", [
    { type: "model_change", id: "model", parentId: null, timestamp: at(0), provider: "actual-provider", modelId: "call-override-model" },
    { type: "thinking_level_change", id: "thinking", parentId: "model", timestamp: at(1), thinkingLevel: "xhigh" },
  ]);
  const legacy = exchange("old", null, 0, { input: 10, output: 5, cost: 0 });
  Object.assign(legacy[1].message, { provider: "legacy-provider", model: "legacy-model" });
  await writeSession(sessionsDir, "stats-legacy", legacy);
  await writeSession(sessionsDir, "stats-empty", []);

  const { stats } = await (await post({ ids })).json();
  assert.deepEqual(stats["stats-settings"].model, { provider: "actual-provider", modelId: "call-override-model" });
  assert.equal(stats["stats-settings"].thinkingLevel, "xhigh");
  assert.equal(stats["stats-settings"].tokens.total, 0);
  assert.deepEqual(stats["stats-legacy"].model, { provider: "legacy-provider", modelId: "legacy-model" });
  assert.equal(stats["stats-legacy"].thinkingLevel, "off");
  assert.equal(stats["stats-empty"].model, null);
  assert.equal(stats["stats-empty"].thinkingLevel, "off");

  await appendFile(path, `${JSON.stringify({ type: "thinking_level_change", id: "off", parentId: "thinking", timestamp: at(2), thinkingLevel: "off" })}\n`);
  const again = await (await post({ ids: ["stats-settings"] })).json();
  assert.equal(again.stats["stats-settings"].thinkingLevel, "off");
  assert.deepEqual(again.stats["stats-settings"].model, stats["stats-settings"].model);
});

test("reads a live manager's selected branch and refreshes settings when only its leaf changes", async (t) => {
  const { sessionsDir, ids } = await scratchAgentDir(t);
  ids.push("stats-branches");
  const path = await writeSession(sessionsDir, "stats-branches", [
    { type: "model_change", id: "root", parentId: null, timestamp: at(0), provider: "provider", modelId: "root-model" },
    { type: "thinking_level_change", id: "root-level", parentId: "root", timestamp: at(1), thinkingLevel: "low" },
    { type: "model_change", id: "other", parentId: "root-level", timestamp: at(2), provider: "other-provider", modelId: "other-model" },
    { type: "thinking_level_change", id: "other-level", parentId: "other", timestamp: at(3), thinkingLevel: "high" },
  ]);
  const manager = SessionManager.open(path);
  globalThis.__piSessions.set("stats-branches", { isAlive: () => true, inner: { sessionManager: manager } });
  const read = async () => (await (await post({ ids: ["stats-branches"] })).json()).stats["stats-branches"];
  assert.deepEqual((await read()).model, { provider: "other-provider", modelId: "other-model" });
  assert.equal((await read()).thinkingLevel, "high");
  const count = manager.getEntries().length;
  manager.branch("root-level");
  assert.equal(manager.getEntries().length, count, "navigation appends no entry");
  assert.deepEqual((await read()).model, { provider: "provider", modelId: "root-model" });
  assert.equal((await read()).thinkingLevel, "low");
  manager.resetLeaf();
  assert.equal((await read()).model, null);
  assert.equal((await read()).thinkingLevel, "off");
  assert.equal(manager.getEntries().length, count, "stats reads never write or start an agent");
});

test("a settled file's summary is kept while its fingerprint holds, and leaves the shared read cache alone", async (t) => {
  const { sessionsDir, ids } = await scratchAgentDir(t);
  invalidateSessionManagerCache();
  t.after(() => invalidateSessionManagerCache());
  // More settled children than the shared SessionManager cache holds (12).
  const paths = [];
  for (let i = 0; i < 20; i++) {
    const id = `stats-family-${i}`;
    ids.push(id);
    paths.push(await writeSession(sessionsDir, id, exchange(`f${i}`, null, 0, { input: 100 + i, output: 1, cost: 0 })));
  }
  const other = await writeSession(sessionsDir, "stats-other", exchange("o", null, 0, { input: 1, output: 1, cost: 0 }));
  ids.push("stats-other");
  const otherManager = openSessionManager(other);
  // A whole-second mtime, which utimes() can put back exactly.
  const mtime = new Date(START);
  await utimes(paths[7], mtime, mtime);

  const first = (await (await post({ ids })).json()).stats;
  assert.equal(first["stats-family-7"].tokens.input, 107);
  assert.strictEqual(openSessionManager(other), otherManager, "the poll evicted no session from the shared cache");

  // Rewrite a child in place with the same size, inode and mtime: only a re-parse could see it.
  const { ino } = await stat(paths[7]);
  await writeFile(paths[7], (await readFile(paths[7], "utf8")).replace('"input":107', '"input":999'));
  await utimes(paths[7], mtime, mtime);
  assert.equal((await stat(paths[7])).ino, ino);
  assert.equal((await (await post({ ids })).json()).stats["stats-family-7"].tokens.input, 107, "a poll of an unchanged file only stats it");

  // A real change moves the fingerprint and is read again.
  const more = exchange("f7b", "f7-a", 100, { input: 5, output: 0, cost: 0 });
  await appendFile(paths[7], `${more.map((line) => JSON.stringify(line)).join("\n")}\n`);
  assert.equal((await (await post({ ids: ["stats-family-7"] })).json()).stats["stats-family-7"].tokens.input, 1004);
});

test("a live session's summary visits only the entries appended since the last poll", async (t) => {
  const { ids } = await scratchAgentDir(t);
  ids.push("stats-live");
  const reads = { usage: 0, provider: 0 };
  // Messages that count the stats' and the settings' reads of them.
  const assistant = (i) => {
    const message = { role: "assistant", content: [{ type: "toolCall", id: `t${i}`, name: "read", arguments: {} }], timestamp: START + i * 1000 };
    Object.defineProperty(message, "usage", { enumerable: true, get: () => { reads.usage++; return usage(10, 1, 0.001); } });
    Object.defineProperty(message, "provider", { enumerable: true, get: () => { reads.provider++; return `p${i}`; } });
    Object.defineProperty(message, "model", { enumerable: true, get: () => "m" });
    return message;
  };
  const manager = SessionManager.inMemory("/work/alpha");
  const turn = (i) => {
    manager.appendMessage({ role: "user", content: "go", timestamp: START + i * 1000 });
    manager.appendMessage(assistant(i));
  };
  manager.appendThinkingLevelChange("high");
  for (let i = 0; i < 500; i++) turn(i);
  globalThis.__piSessions.set("stats-live", { isAlive: () => true, inner: { sessionManager: manager } });
  const read = async () => (await (await post({ ids: ["stats-live"] })).json()).stats["stats-live"];
  const expected = () => {
    const entries = manager.getEntries();
    const saved = { ...reads };
    const stats = computeSessionStats(entries);
    const settings = getSessionSettings(entries, manager.getLeafId());
    Object.assign(reads, saved);
    return { tokens: stats.tokens, toolCalls: stats.toolCalls, ...settings };
  };
  const pick = ({ tokens, toolCalls, model, thinkingLevel }) => ({ tokens, toolCalls, model, thinkingLevel });

  assert.deepEqual(pick(await read()), expected());
  reads.usage = 0;
  reads.provider = 0;
  await read();
  assert.deepEqual(reads, { usage: 0, provider: 0 }, "an unchanged session is answered from the last poll");

  turn(500);
  turn(501);
  const grown = await read();
  assert.deepEqual(pick(grown), expected());
  assert.equal(grown.thinkingLevel, "high");
  assert.deepEqual(grown.model, { provider: "p501", modelId: "m" });
  assert.equal(reads.usage, 2, "only the two new replies were summed");
  assert.ok(reads.provider <= 2, `settings read ${reads.provider} replies`);

  // Moving the leaf back is no append: read the branch again, and get it right.
  manager.branch(manager.getEntries()[10].id);
  assert.deepEqual(pick(await read()), expected());
  turn(502);
  assert.deepEqual(pick(await read()), expected());
});

test("yields between every fixed-size group in longer stats requests", async () => {
  const originalSetImmediate = globalThis.setImmediate;
  for (const count of [1, SESSION_STATS_BATCH_SIZE - 1, SESSION_STATS_BATCH_SIZE, SESSION_STATS_BATCH_SIZE + 1, SESSION_STATS_BATCH_SIZE * 2, SESSION_STATS_BATCH_SIZE * 2 + 1, SESSION_STATS_BATCH_SIZE * 3 + 7]) {
    const ids = Array.from({ length: count }, (_, i) => `missing-${i}`);
    let yields = 0;
    globalThis.setImmediate = (callback, ...args) => {
      yields++;
      return originalSetImmediate(callback, ...args);
    };
    try {
      assert.equal((await post({ ids })).status, 200);
    } finally {
      globalThis.setImmediate = originalSetImmediate;
    }
    assert.equal(yields, Math.floor((count - 1) / SESSION_STATS_BATCH_SIZE), `count=${count}`);
  }
});

test("refuses malformed requests", async () => {
  assert.equal((await post({ ids: [] })).status, 400);
  assert.equal((await post({ ids: ["../etc"] })).status, 400);
  assert.equal((await post({ ids: Array.from({ length: MAX_SESSION_STATS_IDS + 1 }, (_, i) => `s${i}`) })).status, 400);
  assert.equal((await post("{")).status, 400);
  assert.equal((await post({ ids: ["a"] }, { host: "localhost", "Content-Type": "text/plain" })).status, 415);
});

test("live side stats skip inherited history and never rescan it on append", async (t) => {
  const { ids } = await scratchAgentDir(t);
  ids.push("stats-side");
  const manager = SessionManager.inMemory("/work/alpha");
  globalThis.__piSessions.set(ids[0], { isAlive: () => true, inner: { sessionManager: manager } });
  const read = async () => (await (await post({ ids })).json()).stats[ids[0]];
  const append = (role, second) => {
    manager.appendMessage({ role, content: [], usage: usage(10, 2, 0.125), timestamp: START + second * 1000 });
    manager.getLeafEntry().timestamp = at(second);
  };
  manager.appendCustomEntry("pi-web:side", { version: 1, parentSessionId: "main", createdAt: at(10) });
  manager.appendThinkingLevelChange("high");
  append("assistant", 5);
  append("assistant", 10);
  append("user", 11);
  const branch = manager.getLeafId();
  append("assistant", 13);
  const first = await read();
  assert.equal(first.tokens.total, 12);
  assert.equal(first.totalActiveMs, 2000);
  assert.equal(first.thinkingLevel, "high", "settings still include inherited entries");

  const entries = t.mock.method(manager, "getEntries");
  append("assistant", 8); // Older timestamp, even though appended later.
  append("assistant", 16);
  const next = await read();
  assert.equal(next.tokens.total, 24);
  assert.equal(next.cost, 0.25);
  assert.equal(next.totalActiveMs, 5000);
  assert.equal(entries.mock.callCount(), 0, "the append path needs no history array");
  assert.deepEqual(await read(), next);

  manager.branch(branch);
  manager.appendThinkingLevelChange("low");
  append("user", 20);
  append("assistant", 21);
  const branched = await read();
  assert.equal(branched.tokens.total, 36, "count all own branches once");
  assert.equal(branched.totalActiveMs, 6000);
  assert.equal(branched.thinkingLevel, "low");
});

test("the first side marker determines ownership even when discovered after a poll", async (t) => {
  const { ids } = await scratchAgentDir(t);
  ids.push("stats-marker");
  const manager = SessionManager.inMemory("/work/alpha");
  globalThis.__piSessions.set(ids[0], { isAlive: () => true, inner: { sessionManager: manager } });
  const total = async () => (await (await post({ ids })).json()).stats[ids[0]].tokens.total;
  const marker = (second) => manager.appendCustomEntry("pi-web:side", {
    version: 1, parentSessionId: "main", createdAt: at(second),
  });
  for (const second of [1, 3]) {
    manager.appendMessage({ role: "assistant", content: [], usage: usage(5, 1, 0), timestamp: START });
    manager.getLeafEntry().timestamp = at(second);
  }
  assert.equal(await total(), 12);
  const entries = t.mock.method(manager, "getEntries");
  manager.appendThinkingLevelChange("high");
  assert.equal(await total(), 12);
  assert.equal(entries.mock.callCount(), 0, "ordinary appends need no metadata scan");
  marker(2);
  assert.equal(await total(), 6);
  marker(4);
  assert.equal(await total(), 6);
});
