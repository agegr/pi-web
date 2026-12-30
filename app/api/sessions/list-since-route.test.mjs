import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// GET /api/sessions?since=<listToken>: the rows that changed since the answer a page holds.
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { GET } = await jiti.import("./route.ts");
const { invalidateSessionListCache } = await jiti.import("../../../lib/session-reader.ts");

function writeSession(agentDir, cwd, index, text = `prompt ${index}`) {
  const dir = join(agentDir, "sessions", "--work--");
  mkdirSync(dir, { recursive: true });
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const timestamp = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
  const file = join(dir, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
  writeFileSync(file, [
    { type: "session", version: 3, id, timestamp, cwd },
    { type: "message", id: `u${index}`, parentId: null, timestamp, message: { role: "user", content: text, timestamp: Date.parse(timestamp) } },
  ].map((line) => JSON.stringify(line)).join("\n") + "\n");
  return { id, file };
}

function liveWrapper({ id, file, cwd, entries, running = true }) {
  const reads = { entries: 0 };
  const manager = {
    getHeader: () => ({ type: "session", id, cwd, timestamp: "2026-01-02T00:00:00.000Z" }),
    getEntries: () => { reads.entries += 1; return entries; },
    getEntryCount: () => entries.length,
    getLeafId: () => entries.at(-1)?.id ?? null,
    getSessionFile: () => file,
    getSessionName: () => undefined,
  };
  return {
    reads,
    wrapper: {
      isAlive: () => true, isRunning: () => running, isAwaitingInput: () => false,
      hasSuppressedCompletionNotifications: () => false,
      inner: { sessionManager: manager }, sessionId: id, sessionFile: file, cwd,
    },
  };
}

async function list(query = "") {
  const response = await GET(new Request(`http://test/api/sessions${query}`));
  assert.equal(response.status, 200);
  return response.json();
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "pi-web-list-since-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "work");
  mkdirSync(cwd, { recursive: true });
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  const previousRegistry = globalThis.__piSessions;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  globalThis.__piSessions = new Map();
  invalidateSessionListCache();
  t.after(() => {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    globalThis.__piSessions = previousRegistry;
    invalidateSessionListCache();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, agentDir, cwd };
}

test("a page that names its list gets only what changed; one without gets the whole list", async (t) => {
  const { agentDir, cwd } = setup(t);
  const files = [0, 1, 2].map((index) => writeSession(agentDir, cwd, index));
  const full = await list();
  assert.equal(full.sessions.length, 3);
  assert.equal(full.removedSessionIds, undefined);
  assert.match(full.listToken, /^\w+\.\d+$/);

  const same = await list(`?since=${full.listToken}`);
  assert.deepEqual(same.sessions, []);
  assert.deepEqual(same.removedSessionIds, []);
  assert.equal(same.listToken, full.listToken);

  // A run's end elsewhere: one file grows and the version moves.
  appendFileSync(files[1].file, JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-02-01T00:00:00.000Z", message: { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: Date.parse("2026-02-01T00:00:00.000Z") } }) + "\n");
  invalidateSessionListCache();
  const changed = await list(`?since=${full.listToken}`);
  assert.deepEqual(changed.sessions.map((session) => [session.id, session.messageCount]), [[files[1].id, 2]]);
  assert.deepEqual(changed.removedSessionIds, []);
  assert.deepEqual(changed.afterSessionIds, [null], "it moved to the top");
  // Old pages, and pages at another answer, still get what they need.
  const whole = await list();
  assert.deepEqual(whole.sessions.map((session) => session.id), [files[1].id, files[2].id, files[0].id]);
  assert.deepEqual((await list(`?since=${changed.listToken}`)).sessions, []);
  assert.equal((await list("?since=gone.7")).sessions.length, 3, "a token of a restarted server");
  // force=1 rescans and still answers the difference.
  assert.deepEqual((await list(`?force=1&since=${changed.listToken}`)).sessions, []);
});

test("the page's first list, a summary, names what the next answer is compared with", async (t) => {
  const { agentDir, cwd } = setup(t);
  const files = [0, 1, 2].map((index) => writeSession(agentDir, cwd, index));
  await list();
  const row = JSON.stringify({ type: "message", id: "u9", parentId: "u1", timestamp: "2026-01-01T01:00:00.000Z", message: { role: "user", content: "later", timestamp: Date.parse("2026-01-01T01:00:00.000Z") } });
  appendFileSync(files[1].file, `${row}\n`);
  invalidateSessionListCache();
  const summary = await list("?summary=1");
  assert.equal(summary.sessions.length, 3, "whole, without a token");
  assert.deepEqual(summary.sessions.filter((session) => session.detailsPending).map((session) => session.id), [files[1].id]);

  const details = await list(`?force=1&since=${summary.listToken}`);
  assert.deepEqual(details.sessions.map((session) => [session.id, session.messageCount, session.detailsPending]), [[files[1].id, 2, undefined]], "only the row that waited for its details");
  assert.deepEqual(details.removedSessionIds, []);
});

test("live rows: a listed session's entries are never read, a transient one comes and goes", async (t) => {
  const { root, agentDir, cwd } = setup(t);
  const persisted = writeSession(agentDir, cwd, 0);
  const entries = Array.from({ length: 5000 }, (_, k) => ({ type: "message", id: `e${k}`, parentId: k ? `e${k - 1}` : null, timestamp: "2026-01-02T00:00:00.000Z", message: { role: "user", content: "q", timestamp: 1767312000000 + k } }));
  const listed = liveWrapper({ ...persisted, cwd, entries });
  const fresh = liveWrapper({
    id: "11111111-1111-4111-8111-111111111111", file: join(root, "not-written-yet.jsonl"), cwd,
    entries: [{ type: "message", id: "f1", parentId: null, timestamp: "2026-03-01T00:00:00.000Z", message: { role: "user", content: "new prompt", timestamp: Date.parse("2026-03-01T00:00:00.000Z") } }],
  });
  globalThis.__piSessions.set(persisted.id, listed.wrapper);
  const first = await list();
  for (let i = 0; i < 20; i++) await list(`?since=${first.listToken}`);
  assert.equal(listed.reads.entries, 0, "the persisted row wins, so the live one is never built");

  globalThis.__piSessions.set(fresh.wrapper.sessionId, fresh.wrapper);
  const added = await list(`?since=${first.listToken}`);
  assert.deepEqual(added.sessions.map((session) => [session.id, session.transient]), [[fresh.wrapper.sessionId, true]]);
  for (let i = 0; i < 20; i++) await list(`?since=${added.listToken}`);
  assert.equal(fresh.reads.entries, 1, "an unchanged live session is read once");
  globalThis.__piSessions.delete(fresh.wrapper.sessionId);
  const gone = await list(`?since=${added.listToken}`);
  assert.deepEqual(gone.sessions, []);
  assert.deepEqual(gone.removedSessionIds, [fresh.wrapper.sessionId]);
});

test("another agent dir: the difference removes every old row and adds the new ones", async (t) => {
  const { root, agentDir, cwd } = setup(t);
  const old = writeSession(agentDir, cwd, 0);
  const first = await list();
  const otherDir = join(root, "agent-2");
  const other = writeSession(otherDir, cwd, 5, "elsewhere");
  process.env.PI_CODING_AGENT_DIR = otherDir;
  invalidateSessionListCache();
  const moved = await list(`?since=${first.listToken}`);
  assert.deepEqual(moved.sessions.map((session) => session.id), [other.id]);
  assert.deepEqual(moved.removedSessionIds, [old.id]);
});
