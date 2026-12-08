import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

// pi-ai's MODEL_THINKING_LEVELS, spelled out so client code can use it
// without loading pi's schema module; thinking-levels.test.mjs keeps the two equal.
export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const THINKING_LEVEL_SET: ReadonlySet<string> = new Set(THINKING_LEVELS);

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && THINKING_LEVEL_SET.has(value);
}

/**
 * The level pi runs `level` at on a model offering `supported` (its
 * getSupportedThinkingLevels): the level itself, else the nearest one above, else
 * the nearest below. pi-ai's clampThinkingLevel, which takes the model itself.
 */
export function clampThinkingLevel(level: ThinkingLevel, supported: readonly string[]): ThinkingLevel {
  if (supported.includes(level)) return level;
  const index = THINKING_LEVELS.indexOf(level);
  return THINKING_LEVELS.slice(index + 1).find((candidate) => supported.includes(candidate))
    ?? THINKING_LEVELS.slice(0, index).findLast((candidate) => supported.includes(candidate))
    ?? "off";
}
