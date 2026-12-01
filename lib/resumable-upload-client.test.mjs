import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { fileUploadItems, multipartUploadBytes, uploadFiles } = await jiti.import("./file-upload-client.ts");
const { UPLOAD_CHUNK_BYTES: chunk } = await jiti.import("./file-upload-shared.ts");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function install(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else delete globalThis[key];
  });
}

function endpoint(t, respond) {
  const calls = [];
  const storage = new Map();
  install(t, "sessionStorage", {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  });
  install(t, "fetch", async (url, request) => {
    const query = new URL(url, "http://localhost").searchParams;
    const action = query.get("type");
    const offset = Number(query.get("offset"));
    calls.push(action === "upload-chunk" ? offset : action);
    const [status, data] = await respond(action, offset, request.body, query.get("uploadId"));
    return Response.json(data, { status });
  });
  return calls;
}

const select = (firstByte = 1) => {
  const prefix = new Uint8Array(chunk);
  prefix[0] = firstByte;
  return new File([prefix, "x"], "large.bin", { lastModified: 12345 });
};
const send = (file) => uploadFiles("/project", fileUploadItems([file]), "error");

test("reselecting after disconnection only sends bytes past the server's verified checkpoint", async (t) => {
  let connected = false;
  const hashes = [];
  const calls = endpoint(t, async (action, offset, body) => {
    if (action === "upload-start") return [200, { uploadId: "original" }];
    if (action === "upload-status") return [200, { offset: chunk, hashes }];
    if (action === "upload-finish") return [200, { uploaded: ["large.bin"] }];
    if (offset && !connected) throw new TypeError("offline");
    hashes.push(hash(Buffer.from(await body.arrayBuffer())));
    return [200, { offset: offset + body.size }];
  });
  const failed = await send(select());
  assert.equal(failed.status, 207);
  assert.equal(failed.data.errors[0].name, "large.bin");
  assert.equal(failed.data.errors[0].canResume, true);
  assert.deepEqual(calls.splice(0), ["upload-start", 0, chunk, chunk]);
  connected = true;
  assert.deepEqual((await send(select())).data.uploaded, ["large.bin"]);
  assert.deepEqual(calls, ["upload-status", chunk, "upload-finish"]);
});

test("a lost finish reply is recovered only for the same bytes, even with the same file metadata", async (t) => {
  let offline = true;
  let hashes = [];
  let starts = 0;
  const calls = endpoint(t, async (action, offset, body) => {
    if (action === "upload-start") {
      hashes = [];
      return [200, { uploadId: String(++starts) }];
    }
    if (action === "upload-status") return [200, { offset: chunk + 1, hashes, result: { uploaded: ["large.bin"] } }];
    if (action === "upload-finish") {
      if (offline) throw new TypeError("lost reply");
      return [200, { uploaded: ["large.bin"] }];
    }
    hashes.push(hash(Buffer.from(await body.arrayBuffer())));
    return [200, { offset: offset + body.size }];
  });
  assert.equal((await send(select())).status, 207);
  calls.length = 0;
  assert.deepEqual((await send(select())).data.uploaded, ["large.bin"]);
  assert.deepEqual(calls, ["upload-status"]);
  assert.equal((await send(select())).status, 207);
  calls.length = 0;
  offline = false;
  assert.equal((await send(select(2))).status, 200);
  assert.deepEqual(calls, ["upload-status", "upload-start", 0, chunk, "upload-finish"]);
});

test("an expired checkpoint restarts from zero and does not change the target's conflict policy", async (t) => {
  let expired = false;
  const calls = endpoint(t, (action, offset, body) => {
    if (action === "upload-start") {
      assert.equal(JSON.parse(body).conflict, "error");
      return expired ? [409, { conflicts: ["large.bin"] }] : [200, { uploadId: "expired" }];
    }
    if (action === "upload-status") return [404, { error: "expired" }];
    throw new TypeError("offline");
  });
  assert.equal((await send(select())).status, 207);
  calls.length = 0;
  expired = true;
  assert.equal((await send(select())).status, 409);
  assert.deepEqual(calls, ["upload-status", "upload-start"]);
});

test("a split selection rejects duplicate names and reports successes before a later conflict", async (t) => {
  const calls = endpoint(t, (action, offset, body) => {
    if (action === "upload-start") {
      return JSON.parse(body).name === "second.bin" ? [409, { conflicts: ["second.bin"] }] : [200, { uploadId: "1" }];
    }
    if (action === "upload-finish") return [200, { uploaded: ["large.bin"] }];
    return [200, { offset: offset + body.size }];
  });
  const first = select();
  assert.equal((await uploadFiles("/project", fileUploadItems([first, first]), "error")).status, 400);
  assert.deepEqual(calls, []);
  const second = new File([first], "second.bin");
  const reply = await uploadFiles("/project", fileUploadItems([first, second]), "error");
  assert.equal(reply.status, 409);
  assert.deepEqual(reply.data.uploaded, ["large.bin"]);
  assert.deepEqual(reply.data.conflicts, ["second.bin"]);
});

test("large standalone files leave the multipart budget; a folder keeps the whole selection together", () => {
  const first = select();
  const second = new File([first], "second.bin");
  const small = new File(["xx"], "notes.txt");
  assert.equal(multipartUploadBytes(fileUploadItems([first, small])), 2);
  assert.equal(multipartUploadBytes([{ file: first, path: first.name }, { file: second, path: "dir/second.bin" }]), 2 * (chunk + 1));
});

test("a page without Web Crypto safely starts over when it cannot verify a saved prefix", async (t) => {
  let online = false;
  const calls = endpoint(t, (action, offset, body) => {
    if (action === "upload-start") return [200, { uploadId: "1" }];
    if (action === "upload-status") return [200, { offset: chunk, hashes: ["unverified"] }];
    if (action === "upload-finish") return [200, { uploaded: ["large.bin"] }];
    if (offset && !online) throw new TypeError("offline");
    return [200, { offset: offset + body.size }];
  });
  install(t, "crypto", {});
  const failed = await send(select());
  assert.equal(failed.status, 207);
  assert.equal(failed.data.errors[0].canResume, undefined);
  calls.length = 0;
  online = true;
  assert.equal((await send(select())).status, 200);
  assert.deepEqual(calls, ["upload-status", "upload-start", 0, chunk, "upload-finish"]);
});

test("disabled browser storage still allows a large upload and idempotent chunk retry", async (t) => {
  let attempts = 0;
  let offline = false;
  const calls = endpoint(t, (action, offset, body) => {
    if (action === "upload-start") return [200, { uploadId: "1" }];
    if (offline) throw new TypeError("offline");
    if (action === "upload-finish") return [200, { uploaded: ["large.bin"] }];
    if (attempts++ === 0) return [503, { error: "temporarily unavailable" }];
    return [200, { offset: offset + body.size }];
  });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw Error("storage disabled"); } });
  assert.equal((await send(select())).status, 200);
  assert.deepEqual(calls, ["upload-start", 0, 0, chunk, "upload-finish"]);
  offline = true;
  const failed = await send(select());
  assert.equal(failed.status, 207);
  assert.equal(failed.data.errors[0].canResume, undefined);
});
