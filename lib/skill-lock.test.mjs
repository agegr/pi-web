import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { annotateSkillsWithInstallInfo, getGlobalSkillsLockPath } =
  await jiti.import("./skill-lock.ts");

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function makeSkill(name, filePath, scope) {
  return {
    name,
    description: `${name} description`,
    filePath,
    baseDir: filePath.slice(0, -"/SKILL.md".length),
    disableModelInvocation: false,
    sourceInfo: { scope },
  };
}

test("uses the CLI global lock location", () => {
  assert.equal(
    getGlobalSkillsLockPath({ homeDir: "/home/test", xdgStateHome: undefined }),
    join("/home/test", ".agents", ".skill-lock.json"),
  );
  assert.equal(
    getGlobalSkillsLockPath({ homeDir: "/home/test", xdgStateHome: "/state" }),
    join("/state", "skills", ".skill-lock.json"),
  );
});

test("annotates only lock entries that exist in the matching Pi scope", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-skill-lock-"));
  try {
    const cwd = join(root, "project");
    const agentDir = join(root, "home", ".pi", "agent");
    const globalLockPath = join(root, "global-lock.json");
    const projectLockPath = join(cwd, "skills-lock.json");
    const globalSkillPath = join(agentDir, "skills", "edge-tts", "SKILL.md");
    const projectSkillPath = join(cwd, ".pi", "skills", "find-skills", "SKILL.md");
    const manualSkillPath = join(agentDir, "skills", "manual", "SKILL.md");
    const otherAgentSkillPath = join(root, "other-agent", "tts", "SKILL.md");

    for (const path of [globalSkillPath, projectSkillPath, manualSkillPath, otherAgentSkillPath]) {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "---\nname: test\n---\n", "utf8");
    }

    writeJson(globalLockPath, {
      version: 3,
      skills: {
        "edge-tts": {
          source: "https://github.com/aahl/skills.git",
          sourceType: "github",
          skillPath: "skills/edge-tts/SKILL.md",
          skillFolderHash: "global-version",
        },
        tts: { source: "noizai/skills", sourceType: "github" },
      },
    });
    writeJson(projectLockPath, {
      version: 1,
      skills: {
        "find-skills": {
          source: "vercel-labs/skills",
          sourceType: "github",
          skillPath: "skills/find-skills/SKILL.md",
          computedHash: "project-version",
        },
      },
    });

    const annotated = annotateSkillsWithInstallInfo(
      [
        makeSkill("edge-tts", globalSkillPath, "user"),
        makeSkill("find-skills", projectSkillPath, "project"),
        makeSkill("manual", manualSkillPath, "user"),
        makeSkill("tts", otherAgentSkillPath, "user"),
      ],
      { cwd, agentDir, globalLockPath, projectLockPath },
    );

    assert.deepEqual(annotated[0].install, {
      package: "aahl/skills@edge-tts",
      scope: "global",
      source: "aahl/skills",
      sourceType: "github",
      skillsShUrl: "https://skills.sh/aahl/skills/edge-tts",
      skillPath: "skills/edge-tts/SKILL.md",
      versionHash: "global-version",
      canCheckForUpdates: true,
    });
    assert.deepEqual(annotated[1].install, {
      package: "vercel-labs/skills@find-skills",
      scope: "project",
      source: "vercel-labs/skills",
      sourceType: "github",
      skillsShUrl: "https://skills.sh/vercel-labs/skills/find-skills",
      skillPath: "skills/find-skills/SKILL.md",
      versionHash: "project-version",
      canCheckForUpdates: true,
    });
    assert.equal(annotated[2].install, undefined);
    assert.equal(annotated[3].install, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("annotates skills the CLI put in the Agent Skills dirs", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-skill-lock-"));
  try {
    const cwd = join(root, "project");
    const homeDir = join(root, "home");
    const agentDir = join(homeDir, ".pi", "agent");
    const globalLockPath = join(homeDir, ".agents", ".skill-lock.json");
    const projectLockPath = join(cwd, "skills-lock.json");
    const globalSkillPath = join(homeDir, ".agents", "skills", "hyperframes", "SKILL.md");
    const projectSkillPath = join(cwd, ".agents", "skills", "find-skills", "SKILL.md");
    for (const path of [globalSkillPath, projectSkillPath]) {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "---\nname: test\n---\n", "utf8");
    }
    writeJson(globalLockPath, {
      version: 3,
      skills: { hyperframes: { source: "heygen-com/hyperframes", sourceType: "github" } },
    });
    writeJson(projectLockPath, {
      version: 1,
      skills: { "find-skills": { source: "vercel-labs/skills", sourceType: "github" } },
    });

    const [globalSkill, projectSkill] = annotateSkillsWithInstallInfo(
      [
        makeSkill("hyperframes", globalSkillPath, "user"),
        makeSkill("find-skills", projectSkillPath, "project"),
      ],
      { cwd, agentDir, homeDir, projectLockPath },
    );

    assert.equal(globalSkill.install.scope, "global");
    assert.equal(globalSkill.install.skillsShUrl, "https://skills.sh/heygen-com/hyperframes/hyperframes");
    assert.equal(projectSkill.install.scope, "project");
    assert.equal(projectSkill.install.skillsShUrl, "https://skills.sh/vercel-labs/skills/find-skills");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ignores stale lock entries and malformed lock files", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-skill-lock-"));
  try {
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    const missingPath = join(agentDir, "skills", "missing", "SKILL.md");
    const projectSkillPath = join(cwd, ".pi", "skills", "broken", "SKILL.md");
    const globalLockPath = join(root, "global-lock.json");
    const projectLockPath = join(root, "project-lock.json");
    mkdirSync(join(projectSkillPath, ".."), { recursive: true });
    writeFileSync(projectSkillPath, "---\nname: broken\n---\n", "utf8");
    writeJson(globalLockPath, {
      version: 3,
      skills: {
        missing: { source: "owner/repo", sourceType: "github" },
      },
    });
    writeFileSync(projectLockPath, "not json", "utf8");

    const skills = annotateSkillsWithInstallInfo(
      [
        makeSkill("missing", missingPath, "user"),
        makeSkill("broken", projectSkillPath, "project"),
      ],
      { cwd, agentDir, globalLockPath, projectLockPath },
    );

    assert.equal(skills[0].install, undefined);
    assert.equal(skills[1].install, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("does not compare a project ref with the default skills.sh snapshot", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-skill-lock-"));
  try {
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    const projectLockPath = join(cwd, "skills-lock.json");
    const projectSkillPath = join(cwd, ".pi", "skills", "preview", "SKILL.md");
    mkdirSync(join(projectSkillPath, ".."), { recursive: true });
    writeFileSync(projectSkillPath, "---\nname: preview\n---\n", "utf8");
    writeJson(projectLockPath, {
      version: 1,
      skills: {
        preview: {
          source: "owner/repo",
          sourceType: "github",
          skillPath: "skills/preview/SKILL.md",
          ref: "preview",
          computedHash: "project-version",
        },
      },
    });

    const [skill] = annotateSkillsWithInstallInfo(
      [makeSkill("preview", projectSkillPath, "project")],
      { cwd, agentDir, projectLockPath, globalLockPath: join(root, "missing.json") },
    );

    assert.equal(skill.install.ref, "preview");
    assert.equal(skill.install.canCheckForUpdates, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolves project and global lock entries when cwd is the home directory", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-skill-lock-"));
  try {
    const homeDir = join(root, "home");
    const agentDir = join(homeDir, ".pi", "agent");
    const globalLockPath = join(homeDir, ".agents", ".skill-lock.json");
    const projectLockPath = join(homeDir, "skills-lock.json");
    const projectOnlyPath = join(homeDir, ".agents", "skills", "project-only", "SKILL.md");
    const globalOnlyPath = join(homeDir, ".agents", "skills", "global-only", "SKILL.md");
    const bothPath = join(homeDir, ".agents", "skills", "in-both", "SKILL.md");
    for (const path of [projectOnlyPath, globalOnlyPath, bothPath]) {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "---\nname: test\n---\n", "utf8");
    }

    writeJson(globalLockPath, {
      version: 3,
      skills: {
        "global-only": {
          source: "owner/global-repo",
          sourceType: "github",
          skillPath: "skills/global-only/SKILL.md",
          skillFolderHash: "global-hash",
        },
        "in-both": {
          source: "owner/global-both",
          sourceType: "github",
          skillPath: "skills/in-both/SKILL.md",
          skillFolderHash: "global-both-hash",
        },
      },
    });
    writeJson(projectLockPath, {
      version: 1,
      skills: {
        "project-only": {
          source: "owner/project-repo",
          sourceType: "github",
          skillPath: "skills/project-only/SKILL.md",
          computedHash: "project-hash",
        },
        "in-both": {
          source: "owner/project-both",
          sourceType: "github",
          skillPath: "skills/in-both/SKILL.md",
          computedHash: "project-both-hash",
        },
      },
    });

    const annotated = annotateSkillsWithInstallInfo(
      [
        // Even when loaded through the global ~/.agents/skills scan ("user"), a
        // project-installed skill in ~ only appears in ~/skills-lock.json.
        makeSkill("project-only", projectOnlyPath, "user"),
        makeSkill("global-only", globalOnlyPath, "user"),
        makeSkill("in-both", bothPath, "project"),
        makeSkill("in-both", bothPath, "user"),
      ],
      { cwd: homeDir, agentDir, homeDir, globalLockPath, projectLockPath },
    );

    assert.equal(annotated[0].install?.scope, "project");
    assert.equal(annotated[0].install?.source, "owner/project-repo");
    assert.equal(annotated[0].install?.versionHash, "project-hash");
    assert.equal(annotated[1].install?.scope, "global");
    assert.equal(annotated[1].install?.source, "owner/global-repo");
    assert.equal(annotated[2].install?.scope, "project");
    assert.equal(annotated[2].install?.source, "owner/project-both");
    assert.equal(annotated[3].install?.scope, "global");
    assert.equal(annotated[3].install?.source, "owner/global-both");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("normalizes GitHub URL and shorthand variants in lock entries", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-web-skill-lock-"));
  try {
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    const globalLockPath = join(root, "global-lock.json");
    const cases = [
      ["trailing-slash-git", "https://github.com/owner/repo.git/"],
      ["ssh-url", "ssh://git@github.com/owner/repo.git"],
      ["git-protocol", "git://github.com/owner/repo.git"],
      ["github-shorthand", "github:owner/repo"],
      ["uppercase-host", "https://GitHub.com/owner/repo.GIT/"],
    ];
    const skills = [];
    const lockSkills = {};
    for (const [name, source] of cases) {
      const filePath = join(agentDir, "skills", name, "SKILL.md");
      mkdirSync(join(filePath, ".."), { recursive: true });
      writeFileSync(filePath, `---\nname: ${name}\n---\n`, "utf8");
      skills.push(makeSkill(name, filePath, "user"));
      lockSkills[name] = {
        source,
        sourceType: "github",
        skillPath: `skills/${name}/SKILL.md`,
        skillFolderHash: "hash-1",
      };
    }
    writeJson(globalLockPath, { version: 3, skills: lockSkills });

    const annotated = annotateSkillsWithInstallInfo(skills, {
      cwd,
      agentDir,
      globalLockPath,
      projectLockPath: join(root, "missing.json"),
    });

    for (const skill of annotated) {
      assert.equal(skill.install?.source, "owner/repo", skill.name);
      assert.equal(skill.install?.canCheckForUpdates, true, skill.name);
      assert.equal(
        skill.install?.skillsShUrl,
        `https://skills.sh/owner/repo/${skill.name}`,
        skill.name,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
