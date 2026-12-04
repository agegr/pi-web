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

test("a removed worktree's folder still on disk is answered as removed, not as a plain folder (#1925)", async () => {
  const repo = path.join(base, "kept");
  fs.mkdirSync(repo);
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "base");
  const good = path.join(base, "kept-worktrees", "good");
  const leftover = path.join(base, "kept-worktrees", "leftover");
  git(repo, "worktree", "add", "--quiet", "-b", "good", good);
  git(repo, "worktree", "add", "--quiet", "-b", "leftover", leftover);
  allowFileRoot(repo);
  allowFileRoot(good);
  allowFileRoot(leftover);
  git(repo, "worktree", "remove", "--force", leftover);
  fs.mkdirSync(leftover);

  const removed = await listing(leftover);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.projectRoot, repo);
  assert.equal(removed.body.isGit, false);
  assert.equal(removed.body.removedWorktree, true);
  // A worktree git still knows, and a folder outside any repository, are not.
  const kept = await listing(good);
  assert.equal(kept.body.isGit, true);
  assert.equal(kept.body.currentWorktreePath, good);
  assert.equal("removedWorktree" in kept.body, false);
  // A live worktree git refuses (here: another owner) is not taken for removed.
  // No global or system config, whose `safe.directory` (CI's checkout sets
  // `*`) would let git read it anyway.
  const emptyConfig = path.join(base, "empty-gitconfig");
  fs.writeFileSync(emptyConfig, "");
  const refusing = { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1", GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  const saved = Object.fromEntries(Object.keys(refusing).map((key) => [key, process.env[key]]));
  Object.assign(process.env, refusing);
  try {
    const refused = await listing(good);
    assert.equal(refused.body.isGit, false);
    assert.equal("removedWorktree" in refused.body, false);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const plain = path.join(base, "plain");
  fs.mkdirSync(plain);
  allowFileRoot(plain);
  const outside = await listing(plain);
  assert.equal(outside.body.isGit, false);
  assert.equal("removedWorktree" in outside.body, false);
});
