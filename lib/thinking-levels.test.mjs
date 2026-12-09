import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { clampThinkingLevel as piClampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";

const { THINKING_LEVELS, clampThinkingLevel, isThinkingLevel } = await createJiti(import.meta.url).import("./thinking-levels.ts");

test("the reasoning levels are pi's", () => {
  assert.deepEqual([...THINKING_LEVELS], [...MODEL_THINKING_LEVELS]);
});

test("isThinkingLevel accepts pi's levels only", () => {
  for (const level of MODEL_THINKING_LEVELS) assert.equal(isThinkingLevel(level), true);
  assert.equal(isThinkingLevel("auto"), false);
  assert.equal(isThinkingLevel(undefined), false);
});

test("clampThinkingLevel moves a level as pi does on the model", () => {
  const models = [
    { reasoning: false },
    { reasoning: true },
    // #1986: medium and minimal unsupported, xhigh mapped.
    { reasoning: true, thinkingLevelMap: { off: "off", minimal: null, low: "low", medium: null, high: "high", xhigh: "xhigh" } },
    { reasoning: true, thinkingLevelMap: { high: null, max: "max" } },
    { reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: null } },
  ];
  for (const model of models) {
    const supported = getSupportedThinkingLevels(model);
    for (const level of MODEL_THINKING_LEVELS) {
      assert.equal(clampThinkingLevel(level, supported), piClampThinkingLevel(model, level), `${JSON.stringify(model)} ${level}`);
    }
  }
  assert.equal(clampThinkingLevel("medium", getSupportedThinkingLevels(models[2])), "high");
});
