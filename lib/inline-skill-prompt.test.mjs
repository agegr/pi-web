import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { INLINE_SKILL_SOURCE } from "./slash-display.ts";

const { inlineSkillPrompt } = await createJiti(import.meta.url).import("./inline-skill-prompt.ts");

const resolve = (message) => inlineSkillPrompt(message, (name) => name === "review");

test("a registered skill goes through Pi's expansion with the quote and prose as arguments", () => {
  const quote = "> A quote that mentions /skill:review";
  for (const line of ["/skill:review 测试文本", "测试文本 /skill:review"]) {
    const draft = `${quote}\n\n${line}`;
    assert.equal(resolve(draft), `/skill:review ${INLINE_SKILL_SOURCE}${draft}`);
  }
  assert.equal(resolve("测试文本 /skill:review"), `/skill:review ${INLINE_SKILL_SOURCE}测试文本 /skill:review`);
});

test("examples, unknown skills and arguments to other commands stay literal", () => {
  for (const input of ["> /skill:review", "Use `/skill:review`", "```\n/skill:review\n```", "Read [ /skill:review ](file.md)", "Use /skill:unknown", "/name example /skill:review", "!echo /skill:review"]) {
    assert.equal(resolve(input), input);
  }
});
