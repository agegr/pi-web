import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// `tool-fields` imports a sibling for the path it shortens, and Node's ESM resolver
// resolves no extensionless relative import, so this one loads through jiti as the
// rest of the lib tests do.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { toolInputPreview } = await jiti.import("./tool-fields.ts");

test("collapsed tool previews never cut an emoji into an unpaired surrogate", () => {
  const text = "x".repeat(119) + "🔎tail";
  for (const input of [{ command: text }, { query: text }, { questions: [{ question: text }] }]) {
    const preview = toolInputPreview(input);
    assert.equal(preview, "x".repeat(119));
    assert.equal(preview.isWellFormed(), true);
  }
  assert.equal(toolInputPreview({ path: "x".repeat(118) + "🔎tail" }), "x".repeat(118) + "🔎");
});
