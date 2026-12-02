import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-worktrees-route-")));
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

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false,
});
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", stdio: "pipe" });
}

async function listing(cwd) {
  const url = new URL("http://localhost/api/worktrees");
  url.searchParams.set("cwd", cwd);
  const response = await GET(new Request(url));
  return { status: response.status, body: await response.json() };
}

test("a removed worktree's folder is answered as missing, not as outside the roots (#1875)", async () => {
  const repo = path.join(base, "app");
  fs.mkdirSync(repo);
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "base");
  const removed = path.join(base, "app-worktrees", "feature");
  git(repo, "worktree", "add", "--quiet", "-b", "feature", removed);
  // A session's cwd is an allowed root, and stays one once its folder is gone.
  allowFileRoot(repo);
  allowFileRoot(removed);
  git(repo, "worktree", "remove", "--force", removed);

  assert.deepEqual(await listing(removed), {
    status: 400,
    body: { error: `Directory does not exist: ${removed}`, reason: "cwd-missing", cwd: removed },
  });
  assert.equal((await listing(repo)).status, 200);
  // A missing folder outside the roots is still refused without saying it is missing.
  assert.deepEqual(await listing(path.join(os.tmpdir(), "pi-web-not-allowed", "gone")), {
    status: 403,
    body: { error: "Access denied" },
  });
});
