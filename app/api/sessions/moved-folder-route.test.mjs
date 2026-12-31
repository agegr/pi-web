import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const { POST } = await jiti.import("./[id]/moved-folder/route.ts");
const { invalidateSessionListCache, invalidateSessionPathCache } = await jiti.import("../../../lib/session-reader.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

/** A saved session whose project folder was renamed from `old` to `new`. */
async function movedProject(t) {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-moved-route-")));
  const previous = { agentDir: process.env.PI_CODING_AGENT_DIR, registry: globalThis.__piSessions };
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  const oldCwd = join(dir, "old");
  const newCwd = join(dir, "new");
  mkdirSync(oldCwd);
  const manager = SessionManager.create(oldCwd, join(dir, "agent", "sessions", "old"));
  manager.appendMessage({ role: "user", content: "Before the move", timestamp: Date.now() });
  manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: Date.now() });
  renameSync(oldCwd, newCwd);
  invalidateSessionListCache();
  const id = manager.getSessionId();
  t.after(async () => {
    globalThis.__piSessions = previous.registry;
    if (previous.agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous.agentDir;
    invalidateSessionPathCache(id);
    invalidateSessionListCache();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, id, oldCwd, newCwd, path: manager.getSessionFile() };
}

function post(id, body, headers = {}) {
  return POST(
    new Request(`http://localhost/api/sessions/${id}/moved-folder`, {
      method: "POST",
      headers: { host: "localhost", "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
}

function wrapper(cwd, running) {
  const calls = { shutdown: 0, oldPathThere: null };
  return { calls, cwd, isAlive: () => true, isRunning: () => running, shutdown: async () => { calls.shutdown += 1; calls.oldPathThere = existsSync(cwd); } };
}

test("links the old path, keeps the session file as it is, and closes only the old folder's wrappers", async (t) => {
  const { id, oldCwd, newCwd, path } = await movedProject(t);
  const before = readFileSync(path, "utf8");
  const stale = wrapper(oldCwd, false);
  const inNewFolder = wrapper(newCwd, true);
  globalThis.__piSessions = new Map([[id, stale], ["other", inNewFolder]]);

  const response = await post(id, { cwd: newCwd });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: oldCwd, target: newCwd });
  assert.equal(realpathSync(oldCwd), newCwd);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.deepEqual(stale.calls, { shutdown: 1, oldPathThere: false });
  assert.equal(inNewFolder.calls.shutdown, 0, "a run in the new folder goes on");
  assert.ok([...globalThis.__piAdditionalAllowedRoots].some((root) => root === newCwd.replaceAll("\\", "/")));

  const again = await post(id, { cwd: newCwd });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, "cwd-exists");
});

test("refusals create no link", async (t) => {
  const { dir, id, oldCwd, newCwd } = await movedProject(t);
  const refused = async (response, status, code) => {
    const result = await response;
    assert.equal(result.status, status);
    assert.equal((await result.json()).code, code);
    assert.equal(existsSync(oldCwd), false);
  };
  await refused(post(id, { cwd: "relative" }), 400, "cwd-invalid");
  await refused(post(id, {}), 400, "cwd-invalid");
  await refused(post(id, { cwd: join(dir, "nowhere") }), 400, "cwd-invalid");
  await refused(post("unknown-session", { cwd: newCwd }), 404, "not_found");
  await refused(post(id, { cwd: newCwd }, { "Content-Type": "text/plain" }), 415, "request-denied");
  await refused(post(id, { cwd: newCwd }, { origin: "https://evil.example" }), 403, "request-denied");
  globalThis.__piSessions = new Map([[id, wrapper(oldCwd, true)]]);
  await refused(post(id, { cwd: newCwd }), 409, "session-busy");
});
