import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { PARENT_TOOL_TEXT_LIMIT, buildSubagentPromptPlan, parentContextMessages, serializeParentContext, subagentPromptLoaderOptions } = await createJiti(import.meta.url).import("./subagent-prompt.ts");

test("a tool-free subagent uses only its profile as the exact system prompt", () => {
  const plan = buildSubagentPromptPlan({
    profileSystemPrompt: "Review carefully.",
    tools: [],
    task: "Inspect the parser.",
    inheritedParentContext: "Parent context",
  });

  assert.equal(plan.chatOnly, true);
  assert.equal(plan.exactSystemPrompt, "Review carefully.");
  assert.deepEqual(plan.appendSystemPrompt, ["Review carefully."]);
  assert.equal(plan.delegatedTask, "Inspect the parser.\n\nParent context");
});

test("a tool-enabled subagent retains inherited context in its appended system prompt", () => {
  const plan = buildSubagentPromptPlan({
    profileSystemPrompt: "Explore carefully.",
    tools: ["read"],
    task: "Inspect the parser.",
    inheritedParentContext: "Parent context",
  });

  assert.equal(plan.chatOnly, false);
  assert.equal(plan.exactSystemPrompt, undefined);
  assert.deepEqual(plan.appendSystemPrompt, ["Explore carefully.", "Parent context"]);
  assert.equal(plan.delegatedTask, "Inspect the parser.");
});

test("a resource-enabled tool-free subagent keeps the normal system prompt pipeline", () => {
  for (const resources of [
    { loadSkills: true, loadExtensions: false },
    { loadSkills: false, loadExtensions: true },
  ]) {
    const plan = buildSubagentPromptPlan({
      profileSystemPrompt: "Use loaded resources.",
      tools: [],
      ...resources,
      task: "Inspect the parser.",
      inheritedParentContext: "Parent context",
    });

    assert.equal(plan.chatOnly, false);
    assert.equal(plan.exactSystemPrompt, undefined);
    assert.deepEqual(plan.appendSystemPrompt, ["Use loaded resources.", "Parent context"]);
    assert.equal(plan.delegatedTask, "Inspect the parser.");
  }
});

test("replace prompt mode makes the profile body the exact system prompt", () => {
  const plan = buildSubagentPromptPlan({
    profileSystemPrompt: "Only these instructions.",
    tools: ["read"],
    promptMode: "replace",
    task: "Inspect the parser.",
  });
  assert.equal(plan.exactSystemPrompt, "Only these instructions.");
  assert.equal(plan.delegatedTask, "Inspect the parser.");
});

test("replace prompt mode sends inherited context with the task, since the exact prompt drops appendSystemPrompt (#2005)", () => {
  const plan = buildSubagentPromptPlan({
    profileSystemPrompt: "Only these instructions.",
    tools: ["read"],
    promptMode: "replace",
    task: "Inspect the parser.",
    inheritedParentContext: "Parent context",
  });
  assert.equal(plan.chatOnly, false);
  assert.equal(plan.exactSystemPrompt, "Only these instructions.");
  assert.deepEqual(plan.appendSystemPrompt, ["Only these instructions."]);
  assert.equal(plan.delegatedTask, "Inspect the parser.\n\nParent context");
});

const assistant = (content) => ({
  role: "assistant",
  content,
  api: "faux",
  provider: "faux",
  model: "faux-model",
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "toolUse",
  timestamp: 1,
});

test("parent context keeps only what the model sees: text, tool calls and tool result text (#2005)", () => {
  const messages = [
    { role: "system", content: "", sections: { project_context: "PARENT_AGENTS_MD" }, toolsAdded: [{ name: "read", parameters: {} }], timestamp: 1 },
    { role: "user", content: [{ type: "text", text: "Look at this" }, { type: "image", data: "BASE64DATA", mimeType: "image/png" }], timestamp: 1 },
    assistant([
      { type: "thinking", thinking: "private reasoning", thinkingSignature: "SIG" },
      { type: "text", text: "Reading.", textSignature: "TSIG" },
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" }, thoughtSignature: "THSIG" },
    ]),
    { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "file body" }], details: { diff: "DETAILS" }, isError: false, timestamp: 1 },
    assistant([{ type: "thinking", thinking: "only thinking" }]),
    { role: "custom", customType: "note", content: "From an extension", display: true, details: { hidden: "CUSTOM_DETAILS" }, timestamp: 1 },
    { role: "bashExecution", command: "ls", output: "a.ts", exitCode: 0, cancelled: false, truncated: false, timestamp: 1 },
    { role: "bashExecution", command: "secret", output: "EXCLUDED", exitCode: 0, cancelled: false, truncated: false, excludeFromContext: true, timestamp: 1 },
  ];
  assert.deepEqual(parentContextMessages(messages), [
    { role: "user", content: [{ type: "text", text: "Look at this" }, { type: "text", text: "[image/png image omitted]" }] },
    { role: "assistant", content: [{ type: "text", text: "Reading." }, { type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" } }] },
    { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "file body" }] },
    { role: "user", content: [{ type: "text", text: "From an extension" }] },
    { role: "user", content: [{ type: "text", text: "Ran `ls`\n```\na.ts\n```" }] },
  ]);
});

test("a huge tool result's details or image does not crowd out the latest user message (#2005)", () => {
  const messages = [
    { role: "system", content: "s".repeat(80_000), timestamp: 1 },
    { role: "user", content: "first", timestamp: 1 },
    assistant([{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "shot.png" } }]),
    {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      content: [{ type: "image", data: "A".repeat(80_000), mimeType: "image/png" }],
      details: { output: "d".repeat(80_000) },
      isError: false,
      timestamp: 1,
    },
    { role: "user", content: [{ type: "text", text: "LATEST_USER_MARKER" }], timestamp: 1 },
  ];
  const text = serializeParentContext(messages, 1_000);
  assert.ok(!text.startsWith("[Parent context truncated"));
  assert.ok(text.includes("first"));
  assert.ok(text.includes("LATEST_USER_MARKER"));
  assert.ok(text.length < 1_000);
});

test("a long tool text keeps its start and end, so a read file does not push out the request before it (#2005)", () => {
  const source = `START\n${"\tconst value = \"x\";\n".repeat(2_400)}END`;
  const messages = [
    { role: "user", content: "REQUEST_MARKER: read big.ts and have a reviewer check it", timestamp: 1 },
    assistant([{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "big.ts" } }]),
    { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: source }], isError: false, timestamp: 1 },
    assistant([{ type: "toolCall", id: "call-2", name: "write", arguments: { path: "copy.ts", content: source } }]),
  ];
  assert.ok(JSON.stringify(source).length > 50_000);
  const text = serializeParentContext(messages, 50_000);
  assert.ok(!text.startsWith("[Parent context truncated"));
  assert.ok(text.includes("REQUEST_MARKER"));
  const [, , result, call] = JSON.parse(text);
  for (const clipped of [result.content[0].text, call.content[0].arguments.content]) {
    assert.ok(clipped.startsWith("START"));
    assert.ok(clipped.endsWith("END"));
    assert.match(clipped, /\[… \d+ characters omitted …\]/);
    assert.ok(clipped.length < PARENT_TOOL_TEXT_LIMIT + 50);
  }
  assert.equal(call.content[0].arguments.path, "copy.ts");

  const emoji = "😀".repeat(PARENT_TOOL_TEXT_LIMIT);
  const [, , clippedResult] = parentContextMessages([
    messages[0], messages[1],
    { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: emoji }], isError: false, timestamp: 1 },
  ]);
  assert.doesNotMatch(clippedResult.content[0].text, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
});

test("long ! output keeps both ends without displacing or clipping the user's request", () => {
  const request = `Review this spec: ${"x".repeat(PARENT_TOOL_TEXT_LIMIT)}`;
  const output = `START${"y".repeat(50_000)}END`;
  const shell = { role: "bashExecution", command: "npm test", output, exitCode: 1, cancelled: false, truncated: false, timestamp: 1 };
  const text = serializeParentContext([
    { role: "user", content: request, timestamp: 1 },
    shell,
    { ...shell, command: "private", excludeFromContext: true },
    { role: "user", content: "Ask the reviewer.", timestamp: 2 },
  ], 50_000);

  assert.ok(text.includes(request));
  const messages = JSON.parse(text);
  assert.equal(messages.length, 3);
  const log = messages[1].content[0].text;
  assert.match(log, /Ran `npm test`/);
  assert.match(log, /STARTy+\[… \d+ characters omitted …\]y+END/);
  assert.match(log, /Command exited with code 1/);
  assert.equal(shell.output, output);
});

test("parent context over the limit keeps the newest whole messages and says how many were cut (#2005)", () => {
  const messages = [
    { role: "user", content: "first", timestamp: 1 },
    assistant([{ type: "text", text: "a".repeat(100) }]),
    { role: "user", content: "middle", timestamp: 1 },
    { role: "user", content: "latest", timestamp: 1 },
  ];
  const visible = parentContextMessages(messages);
  assert.equal(serializeParentContext(messages, 10_000), JSON.stringify(visible));

  const limit = JSON.stringify(visible.slice(2)).length;
  assert.equal(serializeParentContext(messages, limit), `[Parent context truncated: 2 older messages omitted]\n${JSON.stringify(visible.slice(2))}`);
  assert.equal(serializeParentContext(messages, limit - 1), `[Parent context truncated: 3 older messages omitted]\n${JSON.stringify(visible.slice(3))}`);

  const huge = [{ role: "user", content: "old", timestamp: 1 }, { role: "user", content: `${"x".repeat(200)}END`, timestamp: 1 }];
  const tail = serializeParentContext(huge, 50);
  assert.ok(tail.startsWith("[Parent context truncated: 1 older message omitted, and the start of the latest one]\n…"));
  assert.ok(tail.endsWith(`END"}`));
  assert.equal(tail.split("\n")[1].length, 51);

  // A cut that falls inside an emoji drops its lone second half instead of keeping it.
  const emoji = [{ role: "user", content: "old", timestamp: 1 }, { role: "user", content: `${"😀".repeat(40)}END`, timestamp: 1 }];
  for (const cutAt of [49, 50]) {
    const kept = serializeParentContext(emoji, cutAt).split("\n")[1].slice(1);
    assert.ok(kept.isWellFormed(), `limit ${cutAt}`);
    assert.ok(kept.endsWith(`END"}`));
  }
});

test("prompt loader options discover context files in append mode and suppress them for exact prompts", () => {
  const append = subagentPromptLoaderOptions({
    appendSystemPrompt: ["Explore carefully.", "Parent context"],
  });
  assert.deepEqual(append, {
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: false,
    appendSystemPrompt: ["Explore carefully.", "Parent context"],
  });

  for (const exactSystemPrompt of ["Only these instructions.", ""]) {
    const exact = subagentPromptLoaderOptions({
      appendSystemPrompt: [exactSystemPrompt],
      exactSystemPrompt,
    });
    assert.equal(exact.noPromptTemplates, true);
    assert.equal(exact.noThemes, true);
    assert.equal(exact.noContextFiles, true);
    assert.equal(exact.systemPrompt, " ");
    assert.equal(exact.systemPromptOverride("discovered"), undefined);
    assert.deepEqual(exact.appendSystemPrompt, [exactSystemPrompt]);
  }
});
