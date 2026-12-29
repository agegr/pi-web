// Issue #2075: the pi CLI and pi-web on the same session file. While the page reads the file
// itself, a live wrapper keeps the leaf this process last appended under. Once the CLI pushes
// the session forward and quits, a command sent from the page must append on the file's leaf;
// appending on the wrapper's stale one makes the CLI's turns a dead branch.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// startRpcSession() builds real SDK sessions here; keep them out of ~/.pi.
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const testAgentDir = await mkdtemp(join(tmpdir(), "pi-web-stale-wrapper-agent-"));
process.env.PI_CODING_AGENT_DIR = testAgentDir;
await writeFile(join(testAgentDir, "settings.json"), "{}");

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { getRpcSession, startRpcSession, getStartingSessionManager } = await jiti.import("./../../../lib/rpc-manager.ts");
const { POST } = await jiti.import("./[id]/route.ts");
const { GET: GET_SESSION } = await jiti.import("./../sessions/[id]/route.ts");
const { openSessionManager, invalidateSessionManagerCache } = await jiti.import("./../../../lib/session-reader.ts");

after(async () => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  await rm(testAgentDir, { recursive: true, force: true });
});

/** A persisted session pi-web opened: the wrapper parsed the file up to the entry it wrote. */
async function openSession(t) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-stale-wrapper-cwd-"));
  const created = SessionManager.create(cwd);
  created.appendMessage({ role: "user", content: "the first turn in pi-web", timestamp: Date.now() });
  const sessionId = created.getSessionId();
  const sessionFile = created.getSessionFile();
  assert.ok(sessionFile && existsSync(sessionFile));

  // Chat only keeps the real SDK session free of extensions and skills.
  const { session } = await startRpcSession(sessionId, sessionFile, undefined, { toolNames: [] });
  t.after(async () => {
    await getRpcSession(sessionId)?.shutdown();
    await rm(cwd, { recursive: true, force: true });
  });
  return { sessionId, sessionFile, session };
}

function post(sessionId, body) {
  return POST(
    new Request(`http://localhost/api/agent/${sessionId}`, { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: sessionId }) },
  );
}

function readEntries(sessionFile) {
  return readFileSync(sessionFile, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

/** The pi CLI pushes the same session forward two turns, then quits. */
function appendFromCli(sessionFile) {
  const cli = SessionManager.open(sessionFile);
  cli.appendMessage({ role: "user", content: "a turn only the pi CLI wrote", timestamp: Date.now() });
  cli.appendMessage({ role: "user", content: "another turn from the CLI", timestamp: Date.now() });
  return cli.getLeafId();
}

test("a command appends on the file's leaf, not the leaf the wrapper last wrote", async (t) => {
  const { sessionId, sessionFile, session } = await openSession(t);
  const cliLeaf = appendFromCli(sessionFile);
  assert.equal(
    session.inner.sessionManager.getEntry(cliLeaf),
    undefined,
    "precondition: the wrapper never saw the CLI's turns",
  );

  const response = await post(sessionId, { type: "set_session_name", name: "renamed after the CLI" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, data: null });

  assert.notEqual(getRpcSession(sessionId), session, "the wrapper the file moved past was replaced");
  const last = readEntries(sessionFile).at(-1);
  assert.equal(last.type, "session_info");
  assert.equal(last.name, "renamed after the CLI");
  assert.equal(last.parentId, cliLeaf, "the command hangs off the CLI's last turn");

  // The session still ends on the branch that holds the CLI's turns: what the page shows and
  // what the next send continues.
  assert.equal(getRpcSession(sessionId)?.inner.sessionManager.getLeafId(), last.id);
});

test("a wrapper the file has not moved past keeps serving its commands", async (t) => {
  const { sessionId, sessionFile, session } = await openSession(t);

  const first = await post(sessionId, { type: "set_session_name", name: "renamed in pi-web" });
  assert.equal(first.status, 200);
  const second = await post(sessionId, { type: "set_session_name", name: "renamed again" });
  assert.equal(second.status, 200);

  // The wrapper's own appends leave the file ending where the wrapper ends: no eviction.
  assert.equal(getRpcSession(sessionId), session, "a healthy wrapper is not rebuilt");
  assert.equal(session.inner.sessionManager.getLeafId(), readEntries(sessionFile).at(-1).id);
});

test("a read-only command keeps the wrapper it has", async (t) => {
  const { sessionId, sessionFile, session } = await openSession(t);
  appendFromCli(sessionFile);

  const response = await post(sessionId, { type: "get_state" });
  assert.equal(response.status, 200);

  // Nothing was written, so nothing can be orphaned: tearing the wrapper down would drop an
  // extension's overlay for a status read.
  assert.equal(getRpcSession(sessionId), session, "a read keeps the wrapper");
});

/** A session on disk with no wrapper yet, as the page finds one it opens. */
async function closedSession(t) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-web-stale-wrapper-cwd-"));
  const created = SessionManager.create(cwd);
  created.appendMessage({ role: "user", content: "an earlier turn", timestamp: Date.now() });
  const sessionId = created.getSessionId();
  const sessionFile = created.getSessionFile();
  t.after(async () => {
    await getRpcSession(sessionId)?.shutdown();
    invalidateSessionManagerCache(sessionFile);
    await rm(cwd, { recursive: true, force: true });
  });
  return { sessionId, sessionFile };
}

test("a start writes through the manager the page's read just parsed", async (t) => {
  const { sessionId, sessionFile } = await closedSession(t);
  const read = openSessionManager(sessionFile);

  const { session } = await startRpcSession(sessionId, sessionFile, undefined, { toolNames: [] });
  assert.strictEqual(session.inner.sessionManager, read, "the file was parsed once");
  assert.notStrictEqual(openSessionManager(sessionFile), read, "reads no longer share the wrapper's manager");
});

test("a start never adopts a read the file has moved past", async (t) => {
  const { sessionId, sessionFile } = await closedSession(t);
  const read = openSessionManager(sessionFile);
  const cliLeaf = appendFromCli(sessionFile);

  const { session } = await startRpcSession(sessionId, sessionFile, undefined, { toolNames: [] });
  assert.notStrictEqual(session.inner.sessionManager, read);
  assert.ok(session.inner.sessionManager.getEntry(cliLeaf), "the start opened the file to its end");
});

function readSession(sessionId) {
  return GET_SESSION(
    new Request(`http://localhost/api/sessions/${sessionId}?force=1`),
    { params: Promise.resolve({ id: sessionId }) },
  ).then((res) => res.json());
}

// The page opens a session's event stream, which starts it, before its forced read.
for (const prefetched of [false, true]) {
  test(`the page's read during a start reads the start's manager${prefetched ? " after a prefetch" : ""}`, async (t) => {
    const { sessionId, sessionFile } = await closedSession(t);
    const opens = t.mock.method(SessionManager, "open");
    if (prefetched) openSessionManager(sessionFile);

    const starting = startRpcSession(sessionId, sessionFile, undefined, { toolNames: [] });
    const read = await readSession(sessionId);
    await starting;
    assert.match(JSON.stringify(read.context), /an earlier turn/);
    assert.equal(opens.mock.callCount(), 1, "the file was parsed once");
  });
}

test("a read during a start leaves its manager once the CLI moved past it", async (t) => {
  const { sessionId, sessionFile } = await closedSession(t);
  const starting = startRpcSession(sessionId, sessionFile, undefined, { toolNames: [] });
  assert.ok(getStartingSessionManager(sessionId), "precondition: the start holds its manager");
  appendFromCli(sessionFile);
  assert.equal(getStartingSessionManager(sessionId), undefined, "a read parses the file instead");
  const { session } = await starting;
  assert.equal(getStartingSessionManager(sessionId), undefined, "a registered start holds none");
  assert.ok(session);
});
