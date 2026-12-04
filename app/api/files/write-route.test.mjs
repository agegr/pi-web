import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-write-route-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRoots = globalThis.__piAllowedRootsCache;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piAllowedRootsCache = previousRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { GET, POST } = await jiti.import("./[...path]/route.ts");
const { encodeFilePathForApi } = await jiti.import("../../../lib/file-paths.ts");
const { NextRequest } = await jiti.import("next/server");

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function fixture() {
  const root = fs.mkdtempSync(path.join(base, "project-"));
  fs.writeFileSync(path.join(root, "config.yaml"), "a: 1\r\nb: 2\r\n");
  globalThis.__piAllowedRootsCache = { roots: new Set([root]), expiresAt: Date.now() + 60_000 };
  return root;
}

function params(encoded) {
  return { params: Promise.resolve({ path: encoded.split("/").map(decodeURIComponent) }) };
}

async function read(target) {
  const encoded = encodeFilePathForApi(target);
  const response = await GET(new NextRequest(`http://localhost/api/files/${encoded}?type=read`, {
    headers: { host: "localhost" },
  }), params(encoded));
  return response.json();
}

async function write(target, body) {
  const encoded = encodeFilePathForApi(target);
  const response = await POST(new NextRequest(`http://localhost/api/files/${encoded}?type=write`, {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  }), params(encoded));
  return { status: response.status, data: await response.json() };
}

test("a whole-file read reports the hash a save sends back", async () => {
  const root = fixture();
  const file = path.join(root, "config.yaml");
  const data = await read(file);
  assert.deepEqual(data.edit, { editable: true, sha256: sha256(fs.readFileSync(file)) });

  const saved = await write(file, { text: "a: 1\nb: 3\n", base: data.edit.sha256 });
  assert.equal(saved.status, 200);
  // CRLF in, CRLF out.
  assert.equal(fs.readFileSync(file, "utf8"), "a: 1\r\nb: 3\r\n");
  assert.equal(saved.data.sha256, sha256(fs.readFileSync(file)));
});

test("a save over a file that changed since it was read is refused", async () => {
  const root = fixture();
  const file = path.join(root, "config.yaml");
  const { edit } = await read(file);
  fs.writeFileSync(file, "a: 1\r\nb: 9\r\n");
  const saved = await write(file, { text: "a: 2\n", base: edit.sha256 });
  assert.equal(saved.status, 409);
  assert.equal(fs.readFileSync(file, "utf8"), "a: 1\r\nb: 9\r\n");
});

test("a save only replaces an existing regular file inside the roots", async () => {
  const root = fixture();
  const hash = sha256("");
  assert.equal((await write(path.join(root, "missing.txt"), { text: "x", base: hash })).status, 404);
  assert.equal(fs.existsSync(path.join(root, "missing.txt")), false);

  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, ".git", "config"), "");
  assert.equal((await write(path.join(root, ".git", "config"), { text: "x", base: hash })).status, 403);

  const outside = path.join(base, `outside-${Date.now()}.txt`);
  fs.writeFileSync(outside, "");
  assert.equal((await write(outside, { text: "x", base: hash })).status, 403);
  assert.equal(fs.readFileSync(outside, "utf8"), "");

  if (process.platform !== "win32") {
    fs.symlinkSync(outside, path.join(root, "link.txt"));
    assert.equal((await write(path.join(root, "link.txt"), { text: "x", base: hash })).status, 400);
    assert.equal(fs.readFileSync(outside, "utf8"), "");
    // A link inside the project is shown as its target, but never edited through.
    fs.symlinkSync(path.join(root, "config.yaml"), path.join(root, "inner-link.yaml"));
    const data = await read(path.join(root, "inner-link.yaml"));
    assert.deepEqual(data.edit, { editable: false, reason: "access" });
  }
});

test("a read says why a file is not editable", async () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, "mixed.txt"), "a\r\nb\n");
  assert.deepEqual((await read(path.join(root, "mixed.txt"))).edit, { editable: false, reason: "lineEndings" });
  fs.writeFileSync(path.join(root, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  assert.deepEqual((await read(path.join(root, "latin1.txt"))).edit, { editable: false, reason: "encoding" });
  fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(300 * 1024));
  assert.deepEqual((await read(path.join(root, "big.txt"))).edit, { editable: false, reason: "size" });
});

test("a save refuses a malformed body", async () => {
  const root = fixture();
  const file = path.join(root, "config.yaml");
  assert.equal((await write(file, { text: 1, base: sha256("") })).status, 400);
  assert.equal((await write(file, { text: "x", base: "nope" })).status, 400);
});

test("a folder replaced by a link while the save waits sends nothing outside the roots", { skip: process.platform === "win32" }, async () => {
  const { withFileMutationQueue } = await jiti.import("@earendil-works/pi-coding-agent");
  const root = fixture();
  fs.mkdirSync(path.join(root, "sub"));
  const file = path.join(root, "sub", "a.txt");
  fs.writeFileSync(file, "same\n");
  // Outside the roots, a file with the very same bytes: the hash alone would pass.
  const outside = fs.mkdtempSync(path.join(base, "outside-"));
  fs.writeFileSync(path.join(outside, "a.txt"), "same\n");

  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let entered;
  const holding = new Promise((resolve) => { entered = resolve; });
  const holder = withFileMutationQueue(file, async () => {
    entered();
    await held;
  });
  await holding;

  const saving = write(file, { text: "mine\n", base: sha256("same\n") });
  // Give the save time to reach the queue behind the holder.
  await new Promise((resolve) => setTimeout(resolve, 50));
  fs.renameSync(path.join(root, "sub"), path.join(root, "sub-old"));
  fs.symlinkSync(outside, path.join(root, "sub"));
  release();
  await holder;

  const saved = await saving;
  assert.notEqual(saved.status, 200);
  assert.equal(fs.readFileSync(path.join(outside, "a.txt"), "utf8"), "same\n");
  assert.equal(fs.readFileSync(path.join(root, "sub-old", "a.txt"), "utf8"), "same\n");
});
