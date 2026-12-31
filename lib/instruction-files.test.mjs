import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-instruction-files-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const agentDir = path.join(base, "home", ".pi", "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  fs.rmSync(base, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { editRootsFor, isInstructionFile } = await jiti.import("./instruction-files.ts");

const project = path.join(base, "work", "group", "project");
const roots = new Set([project]);
fs.mkdirSync(path.join(agentDir, "prompts"), { recursive: true });
fs.mkdirSync(project, { recursive: true });

async function loaded() {
  const loader = new DefaultResourceLoader({
    cwd: project, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true, noSkills: true, noThemes: true,
  });
  await loader.reload();
  return [
    ...loader.getAgentsFiles().agentsFiles.map((file) => file.path),
    ...loader.getPrompts().prompts.map((prompt) => prompt.filePath),
  ];
}

test("every context file and own prompt template pi loads from outside the project is an instruction file", async () => {
  fs.writeFileSync(path.join(agentDir, "prompts", "review.md"), "Review it");
  for (const name of ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"]) {
    const files = [agentDir, path.join(base, "work"), path.join(base, "work", "group")].map((dir) => path.join(dir, name));
    for (const file of files) fs.writeFileSync(file, name);
    const paths = await loaded();
    for (const file of files) {
      // A case-insensitive disk has AGENTS.md where AGENTS.MD was written.
      assert.ok(paths.some((loadedPath) => loadedPath.toLowerCase() === file.toLowerCase()), `pi reads ${file}`);
      assert.equal(isInstructionFile(file, roots), true, file);
    }
    for (const loadedPath of paths) assert.equal(isInstructionFile(loadedPath, roots), true, loadedPath);
    for (const file of files) fs.rmSync(file);
  }
});

test("nothing beside them is", () => {
  for (const file of [
    path.join(agentDir, "auth.json"),
    path.join(agentDir, "notes.md"),
    path.join(agentDir, "prompts", "review.txt"),
    path.join(agentDir, "prompts", "sub", "review.md"),
    path.join(agentDir, "skills", "AGENTS.md"),
    path.join(base, "work", "README.md"),
    // Beside the project, not above it.
    path.join(base, "work", "other", "AGENTS.md"),
    path.join(base, "home", "AGENTS.md"),
  ]) {
    assert.equal(isInstructionFile(file, roots), false, file);
    assert.equal(editRootsFor(file, roots), roots);
  }
  assert.deepEqual([...editRootsFor(path.join(agentDir, "AGENTS.md"), roots)], [project, agentDir]);
});
