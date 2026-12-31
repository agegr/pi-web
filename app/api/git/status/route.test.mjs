import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-status-route-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRootsCache = globalThis.__piAllowedRootsCache;
const previousAdditionalRoots = globalThis.__piAdditionalAllowedRoots;
delete globalThis.__piAllowedRootsCache;
delete globalThis.__piAdditionalAllowedRoots;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR);
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piAllowedRootsCache = previousRootsCache;
  globalThis.__piAdditionalAllowedRoots = previousAdditionalRoots;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { NextRequest } = await jiti.import("next/server");

async function status(cwd) {
  const url = new URL("http://localhost/api/git/status");
  if (cwd !== undefined) url.searchParams.set("cwd", cwd);
  const response = await GET(new NextRequest(url));
  return { status: response.status, body: await response.json() };
}

test("lists the changes of an allowed folder", async () => {
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo);
  execFileSync("git", ["-C", repo, "init", "--quiet"]);
  fs.writeFileSync(path.join(repo, "new.txt"), "new\n");
  allowFileRoot(repo);
  const answer = await status(repo);
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.files.map((file) => file.filePath), [path.join(repo, "new.txt")]);
});

test("refuses what is not a folder inside the allowed roots", async () => {
  const allowed = path.join(base, "allowed");
  const outside = path.join(base, "outside");
  fs.mkdirSync(allowed);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(allowed, "file.txt"), "");
  // A link inside the root is judged by where it leads.
  fs.symlinkSync(outside, path.join(allowed, "link"), process.platform === "win32" ? "junction" : "dir");
  allowFileRoot(allowed);

  assert.equal((await status()).status, 400);
  assert.equal((await status("relative/path")).status, 400);
  assert.equal((await status(path.join(allowed, "file.txt"))).status, 400);
  assert.equal((await status(path.join(allowed, "missing"))).status, 404);
  assert.equal((await status(path.join(allowed, "link"))).status, 403);
  // Outside the roots, a folder that exists and one that does not answer alike.
  const there = await status(outside);
  assert.equal(there.status, 403);
  assert.deepEqual(await status(path.join(base, "nowhere")), there);
});
