import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { skillDiagnosticText } = await jiti.import("./SkillsConfig.tsx");
const { interpolateMessage } = await jiti.import("@/lib/i18n/format.ts");
const { enMessages } = await jiti.import("@/lib/i18n/messages/en.ts");

const t = (key, params) => interpolateMessage(enMessages[key], params);
const text = (diagnostic) => skillDiagnosticText(diagnostic, "/work/app", t);

test("a skill pi could not load is named by its file, with pi's reason", () => {
  const warning = { type: "warning", message: "description is required" };
  assert.equal(
    text({ ...warning, path: "/work/app/.pi/skills/changelog/SKILL.md" }),
    "warning: ./.pi/skills/changelog/SKILL.md: description is required",
  );
  assert.equal(
    text({ ...warning, path: "/home/me/.pi/agent/skills/changelog/SKILL.md" }),
    "warning: ~/.pi/agent/skills/changelog/SKILL.md: description is required",
  );
  assert.equal(text({ type: "error", message: "no file to name" }), "error: no file to name");
});

test("a name collision says which copy was kept and which was skipped", () => {
  const kept = "/work/app/.pi/skills/release-notes/SKILL.md";
  const skipped = "/home/me/.pi/agent/skills/release-notes/SKILL.md";
  // pi's `path` is the skipped file: on its own it reads as a broken skill.
  assert.equal(
    text({
      type: "collision",
      message: 'name "release-notes" collision',
      path: skipped,
      collision: { resourceType: "skill", name: "release-notes", winnerPath: kept, loserPath: skipped },
    }),
    'More than one skill is named "release-notes": kept ./.pi/skills/release-notes/SKILL.md, skipped ~/.pi/agent/skills/release-notes/SKILL.md',
  );
});
