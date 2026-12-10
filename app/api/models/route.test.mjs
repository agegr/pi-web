import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { promisify } from "node:util";
import { createJiti } from "jiti";

const execFileAsync = promisify(execFile);

// Where a worktree's folder goes is a setting, so one inherited from the environment would move
// the checkouts these tests assert the place of.
delete process.env.PI_WEB_WORKTREE_BASE_SUFFIX;

// Real paths: `inferRemovedWorktree()` resolves the repo it infers, and the temp folder
// is a link on macOS.
const root = realpathSync(await mkdtemp(join(tmpdir(), "pi-web-models-worktree-")));
const agentDir = join(root, "agent");
const repo = join(root, "repo");
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousOffline = process.env.PI_OFFLINE;
const preservedEnv = {};
for (const key of ["DEEPSEEK_API_KEY", "OPENROUTER_API_KEY", "OPENCODE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
  if (key in process.env) {
    preservedEnv[key] = process.env[key];
    delete process.env[key];
  }
}
process.env.PI_CODING_AGENT_DIR = agentDir;
// The list is served from the SDK's own data and the models.json below, so the route
// never reaches for the network here.
process.env.PI_OFFLINE = "1";

await mkdir(agentDir, { recursive: true });
await writeFile(join(agentDir, "models.json"), JSON.stringify({
  providers: {
    acme: {
      baseUrl: "https://example.invalid/v1",
      apiKey: "sk-test",
      api: "openai-completions",
      models: [{ id: "one", name: "Acme One" }],
    },
  },
}, null, 2));

// A worktree folder is `<repoRoot>-worktrees/<dir>` (what `addWorktree()` makes), and the
// sibling holding `.git` is the repo its removal is inferred back to.
async function initRepo(name) {
  const path = join(root, name);
  await execFileAsync("git", ["init", path]);
  return path;
}
await initRepo("repo");

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
delete globalThis.__piWebProviderModelCatalog;
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");
const { invalidateModelsCache } = await jiti.import("../../../lib/models-cache.ts");
const { GET } = await jiti.import("./route.ts");
// The repo of the removed worktree below is a project some session named, which is what
// makes it an allowed root; the fallback never adds one of its own.
allowFileRoot(repo);

after(async () => {
  for (const [key, val] of Object.entries(preservedEnv)) {
    process.env[key] = val;
  }
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = previousOffline;
  await rm(root, { recursive: true, force: true });
});

async function models(cwd, scope) {
  const url = `http://localhost/api/models?cwd=${encodeURIComponent(cwd)}${scope ? `&scope=${encodeURIComponent(scope)}` : ""}`;
  const response = await GET(new Request(url, { headers: { host: "localhost" } }));
  return { status: response.status, body: await response.json() };
}

test("a removed worktree is listed from the repo it branched from", async () => {
  // A finished subagent run: its worktree is gone, its session still names it as the cwd.
  const removed = join(`${repo}-worktrees`, "pi-web-agent-abc");

  const fromRemoved = await models(removed);
  const fromRepo = await models(repo);

  assert.equal(fromRemoved.status, 200);
  // Not merely some list: the same one the repo answers, which is what a session that ran
  // without worktree isolation gets, plus the folder that is gone: a prompt there is still
  // refused, so the composer shows its banner before one is sent (#1891).
  const { missingCwd, ...list } = fromRemoved.body;
  assert.equal(missingCwd, removed);
  assert.deepEqual(list, fromRepo.body);
  assert.equal(fromRepo.body.missingCwd, undefined, "a folder that exists is never reported gone");
  assert.deepEqual(fromRemoved.body.modelList.map((m) => `${m.provider}:${m.id}`), ["acme:one"], "an empty list would make the comparison say nothing");
});

test("the repo a removed worktree falls back to is authorized as any other cwd", async () => {
  // A repo no session and no `allowFileRoot()` ever named.
  const unknown = await initRepo("unknown");
  const denied = await models(join(`${unknown}-worktrees`, "pi-web-agent-abc"));
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.body, { error: "Access denied" });

  // Granting the worktree folder — what `addWorktree()` does for a live one — is not a
  // grant for the repo: the folder the fallback answers from is the one checked.
  const granted = join(`${unknown}-worktrees`, "granted-only");
  allowFileRoot(granted);
  assert.equal((await models(granted)).status, 403);
});

test("a missing folder that is not a removed worktree of a repo is refused as before", async () => {
  const missing = join(root, "never-existed");
  const gone = await models(missing);
  assert.equal(gone.status, 400);
  assert.equal(gone.body.error, `Directory does not exist: ${missing}`);
  // Typed, so the composer does not call it a model error (#1422).
  assert.equal(gone.body.reason, "cwd-missing");
  assert.equal(gone.body.cwd, missing);

  // The `-worktrees` name alone is not enough: there has to be a repo to fall back to.
  const orphan = await models(join(`${root}-worktrees`, "orphan"));
  assert.equal(orphan.status, 400);
  assert.equal(orphan.body.error, `Directory does not exist: ${join(`${root}-worktrees`, "orphan")}`);
});

test("honors ?scope=all on demand and reports isScoped accurately", async () => {
  await writeFile(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      acme: {
        name: "Acme Gateway",
        baseUrl: "https://example.invalid/v1",
        apiKey: "sk-test",
        api: "openai-completions",
        models: [
          { id: "one", name: "Acme One" },
          { id: "two", name: "Acme Two" },
        ],
      },
    },
  }, null, 2));

  await writeFile(join(agentDir, "settings.json"), JSON.stringify({
    enabledModels: ["acme/one"],
  }, null, 2));
  invalidateModelsCache();

  try {
    const scoped = await models(repo);
    assert.equal(scoped.status, 200);
    assert.equal(scoped.body.isScoped, true);
    assert.deepEqual(scoped.body.modelList.map((m) => `${m.provider}:${m.id}`), ["acme:one"]);
    assert.deepEqual(scoped.body.modelList.map((m) => m.providerName), ["Acme Gateway"]);

    const all = await models(repo, "all");
    assert.equal(all.status, 200);
    assert.equal(all.body.isScoped, false);
    assert.deepEqual(
      all.body.modelList.map((m) => `${m.provider}:${m.id}`),
      ["acme:one", "acme:two"],
    );
    assert.deepEqual(all.body.modelList.map((m) => m.providerName), ["Acme Gateway", "Acme Gateway"]);

    // Caches are independent: scoped call still returns scoped models
    const scopedAgain = await models(repo);
    assert.equal(scopedAgain.status, 200);
    assert.equal(scopedAgain.body.isScoped, true);
    assert.deepEqual(scopedAgain.body.modelList.map((m) => `${m.provider}:${m.id}`), ["acme:one"]);
  } finally {
    await rm(join(agentDir, "settings.json"), { force: true });
    invalidateModelsCache();
  }
});
