import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { promisify } from "node:util";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-export-test-"));
after(() => rm(root, { recursive: true, force: true }));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
const sessionDir = join(process.env.PI_CODING_AGENT_DIR, "sessions", "--work--");
await mkdir(sessionDir, { recursive: true });

// Records a process started the way `pi --export` used to be.
const started = [];
const execFileAsync = promisify(childProcess.execFile);
childProcess.execFile = Object.assign(() => {}, {
  [promisify.custom]: (file, args, options) => { started.push(args); return execFileAsync(file, args, options); },
});
// Records what this thread writes: pi's exporter writes its HTML with writeFileSync().
const written = [];
const writeFileSync = fs.writeFileSync;
fs.writeFileSync = (path, ...rest) => { written.push(String(path)); return writeFileSync(path, ...rest); };
syncBuiltinESMExports();
const { GET } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./[id]/export/route.ts");

async function writeSession(id, text) {
  const at = "2026-12-01T00:00:00.000Z";
  await writeFile(join(sessionDir, `2026-12-01T00-00-00-000Z_${id}.jsonl`), [
    { type: "session", version: 3, id, timestamp: at, cwd: root },
    { type: "message", id: "00000001", parentId: null, timestamp: at, message: { role: "user", content: text, timestamp: 1 } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

async function exported(id) {
  const response = await GET(new Request(`http://localhost/api/sessions/${id}/export`), { params: Promise.resolve({ id }) });
  const html = await response.text();
  assert.equal(response.status, 200, html.slice(0, 500));
  const data = html.match(/<script id="session-data"[^>]*>([^<]*)</)[1];
  return JSON.parse(Buffer.from(data, "base64").toString("utf8"));
}

test("a session is exported without starting a process", async () => {
  const short = "0191a000-0000-7000-8000-000000000001";
  await writeSession(short, "hello export");
  const data = await exported(short);
  assert.equal(data.header.id, short);
  assert.equal(data.entries[0].message.content, "hello export");

  const long = "0191a000-0000-7000-8000-000000000002";
  await writeSession(long, "x".repeat(5 * 1024 * 1024));
  assert.equal((await exported(long)).entries[0].message.content.length, 5 * 1024 * 1024);
  assert.deepEqual(started, []);
});

test("a long session is exported off the server's thread", async () => {
  const id = "0191a000-0000-7000-8000-000000000003";
  await writeSession(id, "x".repeat(1024 * 1024));
  written.length = 0;
  assert.equal((await exported(id)).entries[0].message.content.length, 1024 * 1024);
  assert.deepEqual(written.filter((path) => path.endsWith(".html")), []);
});

test("an export that fails answers 500, in a worker too", async () => {
  process.env.PI_PACKAGE_DIR = root;
  try {
    for (const [id, text] of [["0191a000-0000-7000-8000-000000000004", "short"], ["0191a000-0000-7000-8000-000000000005", "x".repeat(1024 * 1024)]]) {
      await writeSession(id, text);
      const response = await GET(new Request(`http://localhost/api/sessions/${id}/export`), { params: Promise.resolve({ id }) });
      assert.equal(response.status, 500);
      assert.match((await response.json()).error, /Cannot find module/);
    }
  } finally {
    delete process.env.PI_PACKAGE_DIR;
  }
});

const source = await readFile(new URL("./[id]/export/route.ts", import.meta.url), "utf8");

test("session export uses a private per-request temp directory", () => {
  assert.match(source, /mkdtempSync\(join\(tmpdir\(\), "pi-web-export-"\)\)/);
  assert.doesNotMatch(source, /join\(tmpdir\(\), "pi-web-export"\)/);
  assert.match(source, /rmSync\(tempDir, \{ recursive: true, force: true \}\)/);
});
