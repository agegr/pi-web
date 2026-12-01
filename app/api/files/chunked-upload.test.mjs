import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-resume-test-")));
const agent = path.join(base, "agent");
const previousAgent = process.env.PI_CODING_AGENT_DIR;
const previousRoots = globalThis.__piAllowedRootsCache;
process.env.PI_CODING_AGENT_DIR = agent;
test.after(() => {
  if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgent;
  globalThis.__piAllowedRootsCache = previousRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { POST } = await jiti.import("./[...path]/route.ts");
const { encodeFilePathForApi } = await jiti.import("../../../lib/file-paths.ts");
const { UPLOAD_CHUNK_BYTES: CHUNK } = await jiti.import("../../../lib/file-upload-shared.ts");
const { NextRequest } = await jiti.import("next/server");

function fixture() {
  const directory = fs.mkdtempSync(path.join(base, "project-"));
  globalThis.__piAllowedRootsCache = { roots: new Set([directory]), expiresAt: Date.now() + 60_000 };
  return directory;
}

async function send(directory, type, body = "{}", params = {}) {
  const encoded = encodeFilePathForApi(directory);
  const url = `http://localhost/api/files/${encoded}?${new URLSearchParams({ type, ...params })}`;
  const request = new NextRequest(url, {
    method: "POST", headers: { host: "localhost", "content-type": type === "upload-chunk" ? "application/octet-stream" : "application/json" },
    body, ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  });
  return POST(request, { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) });
}

async function start(directory, size, conflict = "error") {
  const response = await send(directory, "upload-start", JSON.stringify({ name: "output.bin", size, conflict }));
  assert.equal(response.status, 200);
  const { uploadId, offset } = await response.json();
  assert.equal(offset, 0);
  return { uploadId };
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("resume reports only complete chunks and publishes a replayable final receipt", async () => {
  const directory = fixture();
  const id = await start(directory, CHUNK + 4);
  const first = Buffer.alloc(CHUNK, 0x61);
  const tail = Buffer.from("tail");
  const part = (body, offset) => send(directory, "upload-chunk", body, { ...id, offset });
  assert.equal((await part(first, 0)).status, 200);
  const interrupted = new ReadableStream({
    pull(controller) {
      if (this.started) controller.error(new Error("connection closed"));
      else { controller.enqueue(tail.subarray(0, 2)); this.started = true; }
    },
  });
  assert.ok(!(await part(interrupted, CHUNK)).ok);
  const status = () => send(directory, "upload-status", "{}", id).then((r) => r.json());
  assert.deepEqual(await status(), { offset: CHUNK, hashes: [sha(first)] });
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.equal((await send(directory, "upload-finish", "{}", id)).status, 409);
  assert.equal((await part("short", CHUNK)).status, 413);
  assert.equal((await part("x", CHUNK)).status, 400);
  // The sender lost its first acknowledgement. Replaying the same bytes is
  // safe even if the receiver already advanced. Divergent bytes cannot splice.
  assert.deepEqual(await (await part(first, 0)).json(), { offset: CHUNK });
  assert.equal((await part(Buffer.alloc(CHUNK, 0x62), 0)).status, 409);
  assert.equal((await part(tail, CHUNK)).status, 200);
  const result = { uploaded: ["output.bin"] };
  const finishes = await Promise.all([send(directory, "upload-finish", "{}", id), send(directory, "upload-finish", "{}", id)]);
  for (const response of finishes) assert.deepEqual(await response.json(), result);
  assert.deepEqual(await status(), { offset: CHUNK + 4, hashes: [sha(first), sha(tail)], result });
  assert.equal(sha(fs.readFileSync(path.join(directory, "output.bin"))), createHash("sha256").update(first).update(tail).digest("hex"));
  assert.deepEqual(fs.readdirSync(path.join(agent, "pi-web-uploads")), []);
});

test("every action is bound to the authorized directory; cancelling discards partial bytes", async () => {
  const directory = fixture();
  const id = await start(directory, 4);
  assert.equal((await send(directory, "upload-chunk", "data", { ...id, offset: 0 })).status, 200);
  const other = fixture();
  assert.equal((await send(other, "upload-status", "{}", id)).status, 404);
  assert.equal((await send(directory, "upload-status", "{}", id)).status, 403);
  globalThis.__piAllowedRootsCache.roots.add(directory);
  assert.equal((await send(directory, "upload-cancel", "{}", id)).status, 200);
  assert.equal((await send(directory, "upload-status", "{}", id)).status, 404);
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.deepEqual(fs.readdirSync(path.join(agent, "pi-web-uploads")), []);
});

test("finish handles a new conflict for all three policies", async () => {
  for (const policy of ["error", "skip", "overwrite"]) {
    const directory = fixture();
    const destination = path.join(directory, "output.bin");
    const id = await start(directory, 0, policy);
    fs.writeFileSync(destination, "created during upload", { mode: 0o640 });
    const response = await send(directory, "upload-finish", "{}", id);
    if (policy === "error") {
      assert.equal(response.status, 409);
      assert.deepEqual((await response.json()).conflicts, ["output.bin"]);
    } else {
      assert.deepEqual(await response.json(), policy === "skip" ? { skipped: ["output.bin"] } : { uploaded: ["output.bin"] });
    }
    assert.equal(fs.readFileSync(destination, "utf8"), policy === "overwrite" ? "" : "created during upload");
    if (process.platform !== "win32") assert.equal(fs.statSync(destination).mode & 0o777, 0o640);
    await send(directory, "upload-cancel", "{}", id);
  }
});

test("cross-device publication keeps the old file intact on copy failure, then retries", async (t) => {
  const directory = fixture();
  const destination = path.join(directory, "output.bin");
  const id = await start(directory, 4, "overwrite");
  await send(directory, "upload-chunk", "done", { ...id, offset: 0 });
  fs.writeFileSync(destination, "original");
  const stat = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (name, ...args) => {
    const result = stat(name, ...args);
    if (String(name).endsWith(".part")) result.dev += 1;
    return result;
  });
  const fail = t.mock.method(fs.promises, "copyFile", async (_source, target) => {
    await fs.promises.writeFile(target, "x");
    throw new Error("copy interrupted");
  });
  assert.equal((await send(directory, "upload-finish", "{}", id)).status, 500);
  assert.deepEqual(fs.readdirSync(directory), ["output.bin"]);
  assert.equal(fs.readFileSync(destination, "utf8"), "original");
  fail.mock.restore();
  assert.equal((await send(directory, "upload-finish", "{}", id)).status, 200);
  assert.equal(fs.readFileSync(destination, "utf8"), "done");
});

test("a volume without hard links creates files exclusively and respects late conflicts", async (t) => {
  const directory = fixture();
  const destination = path.join(directory, "output.bin");
  t.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" }); });
  const fresh = await start(directory, 4);
  await send(directory, "upload-chunk", "data", { ...fresh, offset: 0 });
  assert.deepEqual(await (await send(directory, "upload-finish", "{}", fresh)).json(), { uploaded: ["output.bin"] });
  assert.equal(fs.readFileSync(destination, "utf8"), "data");
  fs.unlinkSync(destination);
  const second = await start(directory, 0);
  const copy = fs.promises.copyFile;
  t.mock.method(fs.promises, "copyFile", async (source, target, flags) => {
    fs.writeFileSync(target, "external writer");
    return copy(source, target, flags);
  });
  assert.equal((await send(directory, "upload-finish", "{}", second)).status, 409);
  assert.equal(fs.readFileSync(destination, "utf8"), "external writer");
  await send(directory, "upload-cancel", "{}", second);
});

test("first upload collects expired crash remnants and idle uploads expire", async (t) => {
  const directory = fixture();
  const storage = path.join(agent, "pi-web-uploads");
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 });
  const stale = path.join(storage, "00000000-0000-4000-8000-000000000000.part");
  fs.writeFileSync(stale, "old data");
  fs.utimesSync(stale, new Date(0), new Date(0));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const id = await start(directory, 4);
  assert.equal(fs.existsSync(stale), false);
  t.mock.timers.tick(60 * 60 * 1000);
  assert.equal((await send(directory, "upload-status", "{}", id)).status, 404);
  assert.deepEqual(fs.readdirSync(storage), []);
});
