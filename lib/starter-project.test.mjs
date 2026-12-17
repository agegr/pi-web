import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { ensureStarterProject, starterProjectPath, STARTER_FILES } =
  await createJiti(import.meta.url).import("./starter-project.ts");

function tempHome(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), "pi-web-starter-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("creates ~/pi-cwd/starter with the sample files", (t) => {
  const home = tempHome(t);
  const dir = ensureStarterProject(home);
  assert.equal(dir, path.join(home, "pi-cwd", "starter"));
  assert.equal(dir, starterProjectPath(home));
  assert.deepEqual(readdirSync(dir).sort(), Object.keys(STARTER_FILES).sort());
  assert.equal(readFileSync(path.join(dir, "AGENTS.md"), "utf8"), STARTER_FILES["AGENTS.md"]);
});

test("opens a starter folder already there as it is", (t) => {
  const home = tempHome(t);
  const dir = ensureStarterProject(home);
  writeFileSync(path.join(dir, "notes.md"), "mine");
  rmSync(path.join(dir, "sales.csv"));
  assert.equal(ensureStarterProject(home), dir);
  assert.equal(readFileSync(path.join(dir, "notes.md"), "utf8"), "mine");
  assert.deepEqual(readdirSync(dir).sort(), ["AGENTS.md", "notes.md"]);
});
