import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { skillAuditTone } = await jiti.import("./SkillsConfig.tsx");

test("audit badges follow riskLevel first and status as fallback", () => {
  assert.equal(skillAuditTone({ provider: "a", status: "pass", riskLevel: "NONE" }), "green");
  assert.equal(skillAuditTone({ provider: "a", status: "pass", riskLevel: "LOW" }), "green");
  assert.equal(skillAuditTone({ provider: "a", status: "pass", riskLevel: "MEDIUM" }), "yellow");
  assert.equal(skillAuditTone({ provider: "a", status: "pass", riskLevel: "HIGH" }), "red");
  assert.equal(skillAuditTone({ provider: "a", status: "fail", riskLevel: "CRITICAL" }), "red");
  assert.equal(skillAuditTone({ provider: "a", status: "pass" }), "green");
  assert.equal(skillAuditTone({ provider: "a", status: "warn" }), "yellow");
  assert.equal(skillAuditTone({ provider: "a", status: "fail" }), "red");
});
