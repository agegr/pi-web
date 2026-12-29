import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// GET /api/sessions/[id]?known=<snapshotRevision>: a page that shows the session already is only told so.
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { GET } = await jiti.import("./[id]/route.ts");
const { invalidateSessionListCache } = await jiti.import("../../../lib/session-reader.ts");

const id = "00000000-0000-4000-8000-000000000001";
const timestamp = "2026-01-01T00:00:00.000Z";
const message = (key, parentId, role, text) => `${JSON.stringify({ type: "message", id: key, parentId, timestamp, message: { role, content: [{ type: "text", text }], timestamp: Date.parse(timestamp) } })}\n`;

test("a read that names the revision on screen gets the history only once it moved", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-known-read-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  invalidateSessionListCache();
  t.after(() => {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    invalidateSessionListCache();
    rmSync(root, { recursive: true, force: true });
  });
  const dir = join(root, "agent", "sessions", "--work--");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id, timestamp, cwd: root })}\n${message("m1", null, "user", "hello")}${message("m2", "m1", "assistant", "hi")}`);

  const read = async (query) => {
    const response = await GET(new Request(`http://test/api/sessions/${id}?tree=summary&force=1${query}`), { params: Promise.resolve({ id }) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const whole = await read("");
  assert.equal(whole.unchanged, undefined);
  assert.equal(whole.context.messages.length, 2);

  const same = await read(`&known=${whole.snapshotRevision}`);
  assert.deepEqual(same, { sessionId: id, unchanged: true, filePath: file, leafId: "m2", snapshotRevision: whole.snapshotRevision });

  appendFileSync(file, message("m3", "m2", "user", "more"));
  const moved = await read(`&known=${whole.snapshotRevision}`);
  assert.equal(moved.unchanged, undefined);
  assert.deepEqual(moved.context.entryIds, ["m1", "m2", "m3"]);
  assert.notEqual(moved.snapshotRevision, whole.snapshotRevision);
});
