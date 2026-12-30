import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-skills-route-"));
const agentDir = join(root, "agent");
const skillsDir = join(agentDir, "skills");
const home = join(root, "home");
const project = join(root, "project");
await mkdir(home, { recursive: true });
await mkdir(project, { recursive: true });
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousHome = process.env.HOME;
process.env.PI_CODING_AGENT_DIR = agentDir;
// The loader also lists ~/.agents/skills; keep the real home out of it.
process.env.HOME = home;

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");
allowFileRoot(project);
const { PATCH } = await jiti.import("./route.ts");

after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await rm(root, { recursive: true, force: true });
});

async function writeSkill(dir, name, frontmatter = "") {
  const filePath = join(dir, name, "SKILL.md");
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(filePath, `---\nname: ${name}\n${frontmatter}description: ${name} skill\n---\n\n# ${name}\n`);
  return filePath;
}

function patchSkills(body) {
  return PATCH(new Request("http://localhost/api/skills", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cwd: project, ...body }),
  }));
}

test("a batch hides every listed skill and reports each file on its own", async () => {
  const visible = await writeSkill(skillsDir, "visible");
  const hidden = await writeSkill(skillsDir, "hidden", "disable-model-invocation: true\n");
  const outside = await writeSkill(join(root, "outside"), "outside");
  const missing = join(skillsDir, "missing", "SKILL.md");
  const hiddenBefore = await stat(hidden);
  const outsideBefore = await readFile(outside, "utf8");

  const response = await patchSkills({
    filePaths: [visible, hidden, outside, missing, visible],
    disableModelInvocation: true,
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    results: [
      { filePath: visible },
      { filePath: hidden },
      { filePath: outside, error: "Skill not found" },
      { filePath: missing, error: "Skill not found" },
    ],
  });
  assert.equal(
    await readFile(visible, "utf8"),
    "---\ndisable-model-invocation: true\nname: visible\ndescription: visible skill\n---\n\n# visible\n",
  );
  // A skill already hidden is not rewritten, and a refused one is untouched.
  assert.equal((await stat(hidden)).mtimeMs, hiddenBefore.mtimeMs);
  assert.equal(await readFile(outside, "utf8"), outsideBefore);
});

test("a batch keeps going past a skill whose frontmatter cannot be edited", async () => {
  const hidden = await writeSkill(skillsDir, "to-show", "disable-model-invocation: true\n");
  const unsupported = join(skillsDir, "unsupported", "SKILL.md");
  await mkdir(join(skillsDir, "unsupported"), { recursive: true });
  // Parsed as frontmatter, but the key sits on a flow-mapping line the surgical
  // editor refuses to rewrite.
  await writeFile(unsupported, "---\n{ name: unsupported, description: flow, disable-model-invocation: true }\n---\nbody\n");

  const response = await patchSkills({ filePaths: [unsupported, hidden], disableModelInvocation: false });
  const { results } = await response.json();

  assert.equal(response.status, 200);
  assert.match(results[0].error, /unsupported frontmatter formatting/);
  assert.deepEqual(results[1], { filePath: hidden });
  assert.doesNotMatch(await readFile(hidden, "utf8"), /disable-model-invocation/);
});

test("a single-skill toggle keeps its original response shape", async () => {
  const skill = await writeSkill(skillsDir, "single");

  const response = await patchSkills({ filePath: skill, disableModelInvocation: true });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  assert.match(await readFile(skill, "utf8"), /disable-model-invocation: true/);

  const refused = await patchSkills({ filePath: join(root, "outside", "outside", "SKILL.md"), disableModelInvocation: true });
  assert.equal(refused.status, 404);
});

test("a skill linked in from outside every allowed root can be toggled (#2003)", async () => {
  const target = join(root, "app-install", "bundled");
  const targetFile = await writeSkill(join(root, "app-install"), "bundled");
  await symlink(target, join(skillsDir, "bundled"), "junction");
  // The path the loader lists, and the panel sends, is the link's.
  const listed = join(skillsDir, "bundled", "SKILL.md");

  const single = await patchSkills({ filePath: listed, disableModelInvocation: true });
  assert.equal(single.status, 200);
  assert.match(await readFile(targetFile, "utf8"), /disable-model-invocation: true/);

  const batch = await patchSkills({ filePaths: [listed], disableModelInvocation: false });
  assert.deepEqual(await batch.json(), { results: [{ filePath: listed }] });
  assert.doesNotMatch(await readFile(targetFile, "utf8"), /disable-model-invocation/);
});

test("only a file the loader lists as a skill is edited", async () => {
  // auth.json and settings.json sit inside the agent dir; a frontmatter block
  // at their top would break them.
  const authPath = join(agentDir, "auth.json");
  const auth = JSON.stringify({ provider: { type: "api_key", key: "test" } });
  await mkdir(agentDir, { recursive: true });
  await writeFile(authPath, auth);
  // Markdown beside a SKILL.md is one of its documents, not a skill.
  await writeSkill(skillsDir, "with-notes");
  const notes = join(skillsDir, "with-notes", "notes.md");
  const notesContent = "---\nname: notes\ndescription: not a skill\n---\n";
  await writeFile(notes, notesContent);

  const single = await patchSkills({ filePath: authPath, disableModelInvocation: true });
  assert.equal(single.status, 404);
  const batch = await patchSkills({ filePaths: [authPath, notes], disableModelInvocation: true });
  assert.deepEqual(await batch.json(), {
    results: [
      { filePath: authPath, error: "Skill not found" },
      { filePath: notes, error: "Skill not found" },
    ],
  });
  assert.equal(await readFile(authPath, "utf8"), auth);
  assert.equal(await readFile(notes, "utf8"), notesContent);
});

test("a skill file linked in on its own switches like a linked folder (#2003)", async () => {
  // A SKILL.md linked into a folder of its own, and a root-level skill file
  // linked into the skills dir: pi loads both from the link's target.
  const elsewhere = join(root, "dotfiles");
  await mkdir(elsewhere, { recursive: true });
  const linkedSkill = join(elsewhere, "linked-skill.md");
  const linkedRoot = join(elsewhere, "linked-root.md");
  await writeFile(linkedSkill, "---\nname: linked-skill\ndescription: linked skill\n---\n");
  await writeFile(linkedRoot, "---\nname: linked-root\ndescription: linked root skill\n---\n");
  await mkdir(join(skillsDir, "linked-skill"), { recursive: true });
  const listedSkill = join(skillsDir, "linked-skill", "SKILL.md");
  const listedRoot = join(skillsDir, "linked-root.md");
  await symlink(linkedSkill, listedSkill);
  await symlink(linkedRoot, listedRoot);

  const response = await patchSkills({ filePaths: [listedSkill, listedRoot], disableModelInvocation: true });
  assert.deepEqual(await response.json(), { results: [{ filePath: listedSkill }, { filePath: listedRoot }] });
  assert.match(await readFile(linkedSkill, "utf8"), /disable-model-invocation: true/);
  assert.match(await readFile(linkedRoot, "utf8"), /disable-model-invocation: true/);
});

test("a read-only skill file is refused with a reason the panel can show", { skip: process.getuid?.() === 0 }, async () => {
  const skill = await writeSkill(skillsDir, "read-only");
  await chmod(skill, 0o444);
  const before = await readFile(skill, "utf8");
  try {
    const single = await patchSkills({ filePath: skill, disableModelInvocation: true });
    assert.equal(single.status, 409);
    assert.deepEqual(await single.json(), { error: "Skill file is read-only", code: "read_only" });

    const batch = await patchSkills({ filePaths: [skill], disableModelInvocation: true });
    assert.deepEqual(await batch.json(), {
      results: [{ filePath: skill, error: "Skill file is read-only", code: "read_only" }],
    });
    assert.equal(await readFile(skill, "utf8"), before);
  } finally {
    await chmod(skill, 0o644);
  }
});

test("a request names an allowed folder before any file is edited", async () => {
  const skill = await writeSkill(skillsDir, "untouched");
  const before = await readFile(skill, "utf8");

  assert.equal((await patchSkills({ filePaths: [skill, 42], disableModelInvocation: true })).status, 400);
  assert.equal((await patchSkills({ filePaths: skill, disableModelInvocation: true })).status, 400);
  assert.equal((await patchSkills({ filePaths: [skill], disableModelInvocation: "yes" })).status, 400);
  assert.equal((await patchSkills({ filePath: skill, disableModelInvocation: "yes" })).status, 400);
  assert.equal((await patchSkills({ cwd: 42, filePath: skill, disableModelInvocation: true })).status, 400);
  assert.equal((await patchSkills({ cwd: "", filePath: skill, disableModelInvocation: true })).status, 400);
  assert.equal((await patchSkills({ cwd: "", filePaths: [skill], disableModelInvocation: true })).status, 400);
  assert.equal((await patchSkills({ cwd: join(root, "outside"), filePath: skill, disableModelInvocation: true })).status, 403);
  assert.equal(await readFile(skill, "utf8"), before);
});
