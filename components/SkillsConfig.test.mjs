import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { skillErrorFor } = await jiti.import("./SkillsConfig.tsx");

test("a failed switch or update shows under its own skill only", () => {
  const error = { key: "/skills/a/SKILL.md", message: "Skill file is read-only" };
  assert.equal(skillErrorFor(error, "/skills/a/SKILL.md"), "Skill file is read-only");
  assert.equal(skillErrorFor(error, "/skills/b/SKILL.md"), null);
  assert.equal(skillErrorFor(error, null), null);
  assert.equal(skillErrorFor(null, "/skills/a/SKILL.md"), null);
  // "Check for updates" on the whole list failed: every skill's detail says so.
  assert.equal(skillErrorFor({ key: null, message: "offline" }, "/skills/b/SKILL.md"), "offline");
});
