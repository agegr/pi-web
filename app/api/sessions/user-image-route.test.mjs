import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { GET } = await jiti.import("./[id]/entries/[entryId]/user-image/route.ts");
const { buildSessionContext, cacheSessionPath, invalidateSessionPathCache } = await jiti.import("../../../lib/session-reader.ts");
const { userMessageKey } = await jiti.import("../../../lib/prompt-recovery.ts");
const { restoreHistoryUploads, getUserMessageDraftImages } = await jiti.import("../../../lib/composer-images.ts");
const id = "upload-test";
const timestamp = "2026-01-01T00:00:00.000Z";
function entry(content) {
  return { type: "message", id: "u1", parentId: null, timestamp, message: { role: "user", content, timestamp: 1 } };
}
function defer(record) {
  return buildSessionContext([record], undefined, { sessionId: id, deferUploads: true }).messages[0];
}

test("ten uploads fit in a session view without rewriting raw history", () => {
  const data = Buffer.alloc(2_567_000, 42).toString("base64");
  const record = entry(Array.from({ length: 10 }, () => ({ type: "image", data, mimeType: "image/png" })));
  const after = defer(record);
  assert.equal(after.content.length, 10);
  assert.ok(data.length * 10 > 32 * 1024 * 1024);
  assert.ok(JSON.stringify(after).length < 4096);
  assert.equal(record.message.content[0].data, data);
  assert.equal(buildSessionContext([record]).messages[0].content[0].data, data);
});

test("deferred uploads preserve block indices, original bytes and draft identity", async (t) => {
  // A 1x1 PNG: the route serves the stored bytes as they are.
  const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const data = original.toString("base64");
  const record = entry([
    { type: "text", text: "inspect" },
    { type: "image", mimeType: "image/png", data },
    { type: "image", source: { type: "base64", media_type: "image/png", data } },
    { type: "image", data, mimeType: "image/svg+xml" },
  ]);
  const dir = await mkdtemp(join(tmpdir(), "pw-uploads-"));
  const path = join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
  const entries = [{ type: "session", version: 3, id, timestamp, cwd: dir }, record];
  await writeFile(path, entries.map((row) => JSON.stringify(row)).join("\n") + "\n");
  cacheSessionPath(id, path);
  t.after(async () => {
    invalidateSessionPathCache(id);
    await rm(dir, { recursive: true, force: true });
  });
  const message = defer(record);
  assert.equal(userMessageKey(message), userMessageKey(record.message));
  assert.deepEqual(message.content[3], record.message.content[3]);
  const url = message.content[1].source.url;
  assert.equal(url, `/api/sessions/${id}/entries/u1/user-image?blockIndex=1`);
  const get = (path) => GET(new Request("http://localhost" + path), { params: Promise.resolve({ id, entryId: "u1" }) });
  for (const block of message.content.slice(1, 3)) {
    const full = await get(block.source.url);
    assert.equal(full.headers.get("content-type"), "image/png");
    assert.match(full.headers.get("cache-control"), /^private, /);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), original);
  }
  assert.equal((await get(url.replace("=1", "=0"))).status, 404);
  assert.equal((await get(url.replace("=1", "=3"))).status, 415);
  assert.equal((await get(url.replace("=1", "=-1"))).status, 400);

  const previous = globalThis.FileReader;
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      this.result = "data:image/png;base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
      this.onload();
    }
  };
  t.after(() => { globalThis.FileReader = previous; });
  const fetchMock = t.mock.method(globalThis, "fetch", get);
  const restored = await restoreHistoryUploads(message, new AbortController().signal);
  assert.deepEqual(getUserMessageDraftImages(restored), getUserMessageDraftImages(record.message));
  fetchMock.mock.mockImplementation(async () => new Response(null, { status: 401 }));
  await assert.rejects(restoreHistoryUploads(message, new AbortController().signal));
});
