import assert from "node:assert/strict";
import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Agent-facing notes name files by path. A path that no longer exists sends the
// next reader to nothing, so a rename or a deletion fixes the notes with it.
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const notes = ["AGENTS.md", "CONTEXT.md", "CONTRIBUTING.md"]
  .concat(existsSync(join(root, "docs/agents")) ? readdirSync(join(root, "docs/agents")).map((name) => `docs/agents/${name}`) : [])
  .filter((path) => path.endsWith(".md") && existsSync(join(root, path)));
const REPO_PATH = /`((?:app|bin|components|docs|e2e|examples|hooks|lib|public)\/[^`\s]+?)`/g;

test("AGENTS.md lists every topic note, and each note lists its files", () => {
  const index = readFileSync(join(root, "AGENTS.md"), "utf8");
  for (const note of notes.filter((path) => path.startsWith("docs/agents/"))) {
    assert.ok(index.includes(`](${note}): `), `AGENTS.md does not list ${note}`);
    assert.match(readFileSync(join(root, note), "utf8"), /^# .+\r?\n\r?\nFiles: `/, `${note} does not start with its files`);
  }
});

test("every repo path an agent note names exists", () => {
  const missing = [];
  for (const note of notes) {
    for (const [, raw] of readFileSync(join(root, note), "utf8").matchAll(REPO_PATH)) {
      const path = raw.replace(/:\d+$/, "").replace(/[),.;]+$/, "");
      const found = /[*?]/.test(path) ? globSync(path, { cwd: root }).length > 0 : existsSync(join(root, path));
      if (!found) missing.push(`${note}: ${path}`);
    }
  }
  assert.deepEqual(missing, []);
});
