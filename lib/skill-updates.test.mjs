import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  buildSkillUpdateArgs,
  checkSkillUpdate,
  checkSkillUpdates,
  skillUpdateKey,
} = await jiti.import("./skill-updates.ts");

function install(overrides = {}) {
  return {
    package: "owner/repo@example-skill",
    scope: "global",
    source: "owner/repo",
    sourceType: "github",
    skillsShUrl: "https://skills.sh/owner/repo/example-skill",
    skillPath: "skills/example-skill/SKILL.md",
    versionHash: "current-hash",
    canCheckForUpdates: true,
    ...overrides,
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("compares a global lock version with the remote Git tree", async () => {
  const seen = [];
  const upToDate = await checkSkillUpdate(install(), {
    fetcher: async (url) => {
      seen.push(url);
      return jsonResponse({
        sha: "root-hash",
        tree: [{ type: "tree", path: "skills/example-skill", sha: "current-hash" }],
      });
    },
  });

  assert.equal(upToDate.state, "up-to-date");
  assert.equal(upToDate.latestVersion, "current-hash");
  assert.match(seen[0], /repos\/owner\/repo\/git\/trees\/HEAD/);

  const available = await checkSkillUpdate(install(), {
    fetcher: async () => jsonResponse({
      sha: "root-hash",
      tree: [{ type: "tree", path: "skills/example-skill", sha: "next-hash" }],
    }),
  });
  assert.equal(available.state, "update-available");
  assert.equal(available.currentVersion, "current-hash");
  assert.equal(available.latestVersion, "next-hash");
});

test("uses the repository hash for a root global skill", async () => {
  for (const skillPath of ["SKILL.md", "./SKILL.md", "/SKILL.md", ".\\SKILL.md"]) {
    const result = await checkSkillUpdate(install({ skillPath }), {
      fetcher: async () => jsonResponse({ sha: "next-root", tree: [] }),
    });

    assert.equal(result.state, "update-available", skillPath);
    assert.equal(result.latestVersion, "next-root", skillPath);
    assert.deepEqual(buildSkillUpdateArgs(install({ skillPath }))[2], "owner/repo", skillPath);
  }
});

test("normalizes leading ./, /, backslashes, and repeated slashes in nested skill lock paths", async () => {
  for (const skillPath of [
    "./skills/example-skill/SKILL.md",
    "/skills/example-skill/SKILL.md",
    ".\\skills\\example-skill\\SKILL.md",
    "/skills//example-skill//SKILL.md",
    "./skills/example-skill/",
  ]) {
    const result = await checkSkillUpdate(install({ skillPath }), {
      fetcher: async () => jsonResponse({
        sha: "root-hash",
        tree: [{ type: "tree", path: "skills/example-skill", sha: "current-hash" }],
      }),
    });
    assert.equal(result.state, "up-to-date", skillPath);
    assert.equal(buildSkillUpdateArgs(install({ skillPath }))[2], "owner/repo/skills/example-skill", skillPath);
  }
});

test("compares a project lock version with the skills.sh snapshot", async () => {
  let requestedUrl = "";
  const result = await checkSkillUpdate(install({ scope: "project" }), {
    skillsApiBase: "https://skills.test",
    fetcher: async (url) => {
      requestedUrl = url;
      return jsonResponse({ hash: "current-hash" });
    },
  });

  assert.equal(result.state, "up-to-date");
  assert.equal(
    requestedUrl,
    "https://skills.test/api/download/owner/repo/example-skill",
  );
});

test("returns unsupported without making a remote request", async () => {
  let called = false;
  const result = await checkSkillUpdate(
    install({ canCheckForUpdates: false, versionHash: undefined }),
    { fetcher: async () => { called = true; return jsonResponse({}); } },
  );

  assert.equal(result.state, "unsupported");
  assert.equal(called, false);
});

test("returns a scoped error when the remote check fails", async () => {
  const result = await checkSkillUpdate(install(), {
    fetcher: async () => jsonResponse({}, 503),
  });

  assert.equal(result.state, "error");
  assert.equal(result.message, "HTTP 503");
  assert.equal(skillUpdateKey(install()), "global\0owner/repo@example-skill");
});

test("falls back to Git when the GitHub API is rate limited", async () => {
  let resolved = false;
  const result = await checkSkillUpdate(install(), {
    fetcher: async () => jsonResponse({}, 403),
    resolveGitTreeHash: async () => {
      resolved = true;
      return "next-hash";
    },
  });

  assert.equal(resolved, true);
  assert.equal(result.state, "update-available");
  assert.equal(result.latestVersion, "next-hash");
});

test("asks Git for a folder GitHub's truncated tree listing left out", async () => {
  const asked = [];
  const check = (tree, truncated, gitHash) => checkSkillUpdate(install(), {
    fetcher: async () => jsonResponse({ sha: "root-hash", tree, truncated }),
    resolveGitTreeHash: async ({ skillPath }) => {
      asked.push(skillPath);
      return gitHash;
    },
  });

  assert.equal((await check([], true, "current-hash")).state, "up-to-date");
  const available = await check([], true, "next-hash");
  assert.equal(available.state, "update-available");
  assert.equal(available.latestVersion, "next-hash");
  assert.equal((await check([], true, undefined)).message, "Remote skill path was not found.");
  assert.equal(asked.length, 3);

  // A folder the listing does have, or a complete listing, needs no Git request.
  const listed = [{ type: "tree", path: "skills/example-skill", sha: "current-hash" }];
  assert.equal((await check(listed, true, "next-hash")).state, "up-to-date");
  assert.equal((await check([], false, "next-hash")).message, "Remote skill path was not found.");
  assert.equal(asked.length, 3);
});

test("reads a folder's hash from Git, and a removed folder as not found", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-skill-git-"));
  const repo = join(root, "owner", "repo.git");
  const git = (...args) => execFileSync("git", [
    "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args,
  ], { encoding: "utf8" }).trim();
  mkdirSync(join(repo, "skills", "example-skill"), { recursive: true });
  writeFileSync(join(repo, "skills", "example-skill", "SKILL.md"), "example\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "init");

  // Git reads https://github.com/ from the folder above instead.
  const redirect = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${root}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/",
  };
  const saved = Object.fromEntries(Object.keys(redirect).map((key) => [key, process.env[key]]));
  Object.assign(process.env, redirect);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  const truncated = {
    fetcher: async () => jsonResponse({ sha: "root-hash", tree: [], truncated: true }),
  };
  const found = await checkSkillUpdate(install(), truncated);
  assert.equal(found.latestVersion, git("rev-parse", "HEAD:skills/example-skill"));
  const dotFound = await checkSkillUpdate(install({ skillPath: "./skills/example-skill/SKILL.md" }), truncated);
  assert.equal(dotFound.latestVersion, found.latestVersion);
  const rootFound = await checkSkillUpdate(install({ skillPath: "./SKILL.md" }), {
    fetcher: async () => jsonResponse({}, 403),
  });
  assert.equal(rootFound.latestVersion, git("rev-parse", "HEAD^{tree}"));
  assert.equal(buildSkillUpdateArgs(install({ skillPath: "docs/my-skill.md" }))[2], "owner/repo/docs/my-skill.md");
  const removed = await checkSkillUpdate(install({ skillPath: "skills/gone/SKILL.md" }), truncated);
  assert.equal(removed.message, "Remote skill path was not found.");
});

test("builds Pi-only update commands for each scope", () => {
  assert.deepEqual(buildSkillUpdateArgs(install()), [
    "skills",
    "add",
    "owner/repo/skills/example-skill",
    "--skill",
    "example-skill",
    "-y",
    "--agent",
    "pi",
    "-g",
  ]);
  assert.deepEqual(buildSkillUpdateArgs(install({ scope: "project" })), [
    "skills",
    "add",
    "owner/repo/skills/example-skill",
    "--skill",
    "example-skill",
    "-y",
    "--agent",
    "pi",
  ]);
  assert.deepEqual(buildSkillUpdateArgs(install({ ref: "release/v2" })), [
    "skills",
    "add",
    "owner/repo/skills/example-skill#release%2Fv2",
    "--skill",
    "example-skill",
    "-y",
    "--agent",
    "pi",
    "-g",
  ]);
});

test("reuses one remote request for skills from the same GitHub source", async () => {
  let requests = 0;
  const results = await checkSkillUpdates([
    install(),
    install({
      package: "owner/repo@another-skill",
      skillPath: "skills/another-skill/SKILL.md",
      versionHash: "another-hash",
    }),
  ], {
    fetcher: async () => {
      requests++;
      return jsonResponse({
        sha: "root-hash",
        tree: [
          { type: "tree", path: "skills/example-skill", sha: "current-hash" },
          { type: "tree", path: "skills/another-skill", sha: "another-hash" },
        ],
      });
    },
  });

  assert.equal(requests, 1);
  assert.deepEqual(results.map((item) => item.state), ["up-to-date", "up-to-date"]);
});
