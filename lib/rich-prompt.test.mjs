import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildResponsePrompt } = await jiti.import("./response-policy.ts");
const {
  createRichResponsePromptExtension,
  withRichResponsePrompt,
  RICH_RESPONSE_PROMPT_EXTENSION_NAME,
  RICH_RESPONSE_PROMPT_SECTION,
} = await jiti.import("./rich-prompt.ts");

const extension = {
  version: 1,
  type: "ext.runner.duration",
  description: "Duration of a run",
  fields: { seconds: "number" },
  example: { seconds: 42 },
  template: { type: "metric", props: { label: "Seconds", value: { field: "seconds" } } },
};

function loadHandlers(richExtension) {
  const handlers = new Map();
  richExtension.factory({
    on: (event, handler) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
  });
  return handlers;
}

function event(overrides = {}) {
  const sections = { existing: "<existing>kept</existing>" };
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt: "draw it",
    systemPrompt: "base prompt",
    systemPromptOptions: {
      appendSystemPrompt: "user addendum",
      sections,
      forceSystemPrompt: undefined,
    },
    ...overrides,
  };
}

test("adds the response prompt as a separate section for an opted-in direct prompt only", async () => {
  let extensions = [extension];
  const binding = { getExtensions: () => extensions };
  const rich = createRichResponsePromptExtension(binding);
  assert.equal(rich.name, RICH_RESPONSE_PROMPT_EXTENSION_NAME);
  assert.equal(rich.hidden, true);
  const handler = loadHandlers(rich).get("before_agent_start");

  // Off: no scope at all leaves the prompt untouched.
  const off = event();
  assert.equal(handler(off, {}), undefined);
  assert.deepEqual(off.systemPromptOptions.sections, { existing: "<existing>kept</existing>" });

  // On: appended alongside existing sections, no full-prompt override.
  const on = event();
  const result = await withRichResponsePrompt(binding, () => handler(on, {}));
  assert.equal(result, undefined);
  assert.equal(on.systemPromptOptions.forceSystemPrompt, undefined);
  assert.equal(on.systemPromptOptions.appendSystemPrompt, "user addendum");
  assert.equal(on.systemPromptOptions.sections.existing, "<existing>kept</existing>");
  assert.equal(on.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION], buildResponsePrompt([extension]));
  assert.notEqual(on.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION], buildResponsePrompt());

  // Extensions are read when the run is prepared, not when the extension loaded.
  extensions = [];
  const refreshed = event();
  await withRichResponsePrompt(binding, () => handler(refreshed, {}));
  assert.equal(refreshed.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION], buildResponsePrompt());
});

test("one scoped prompt applies once and does not leak from custom or other bindings", async () => {
  const bindingA = { getExtensions: () => [] };
  const bindingB = { getExtensions: () => [] };
  const handler = loadHandlers(createRichResponsePromptExtension(bindingA)).get("before_agent_start");

  // The binding identity isolates sessions sharing this process.
  const other = event();
  await withRichResponsePrompt(bindingB, () => handler(other, {}));
  assert.equal(other.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION], undefined);

  // A custom-triggered run is not a direct user prompt and does not consume the scope.
  const custom = event({ messageType: "custom" });
  await withRichResponsePrompt(bindingA, async () => {
    assert.equal(handler(custom, {}), undefined);
    assert.equal(custom.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION], undefined);
    const first = event();
    handler(first, {});
    assert.ok(first.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION]);
    // A later run inheriting this async context sees the scope already used.
    const later = event();
    handler(later, {});
    assert.equal(later.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION], undefined);
  });

  // An exact forced prompt is never overwritten.
  const exact = event();
  exact.systemPromptOptions.forceSystemPrompt = "exact prompt";
  await withRichResponsePrompt(bindingA, () => handler(exact, {}));
  assert.equal(exact.systemPromptOptions.forceSystemPrompt, "exact prompt");
  assert.equal(exact.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION], undefined);

  // A failing catalog read leaves the prompt as it was.
  const broken = { getExtensions: () => { throw new Error("unreadable"); } };
  const brokenHandler = loadHandlers(createRichResponsePromptExtension(broken)).get("before_agent_start");
  const failed = event();
  await withRichResponsePrompt(broken, () => brokenHandler(failed, {}));
  assert.equal(failed.systemPromptOptions.sections[RICH_RESPONSE_PROMPT_SECTION], undefined);
});
