import assert from "node:assert/strict";
import test from "node:test";
import { classifyTool, modelKind, sessionActivity } from "./session-activity.ts";

test("tool names give fixed categories, including generic and named shells", () => {
  for (const [kind, names] of Object.entries({
    terminal: ["powershell"], bash: ["bash"], shell: ["shell", "exec", "exec_command"],
    python: ["python"], read: ["read"], edit: ["edit", "write", "apply_patch"],
    search: ["ffgrep", "fffind", "grep", "find", "ls"],
    web: ["fetch_content", "get_search_content", "source_check", "web_search"],
    agent: ["Agent", "subagent", "get_subagent_result"], tool: ["custom", "constructor"],
  })) {
    for (const name of names) assert.equal(classifyTool(name, null), kind, name);
  }
});

test("command detection is bounded and gives Python and Git priority", () => {
  for (const [cmd, kind] of [
    ["npm test && git status | uv run python3.12 script.py", "python"],
    ["sudo pip3 install example", "python"], ["pnpm test; git diff", "git"],
    ['& "C:\\tools\\NODE.EXE" script.js', "node"], ["npx.cmd tsc", "npm"],
    ["yarn && bun", "yarn"], ["pnpm test", "pnpm"], ["bun run", "bun"],
    ["echo git status", "shell"], ["x".repeat(8192) + "; python", "shell"],
  ]) assert.equal(classifyTool("exec_command", { cmd }), kind, cmd);
  assert.equal(classifyTool("bash", { command: {} }), "bash");
});

test("model id wins over provider and unknown models stay generic", () => {
  for (const [id, kind] of [
    ["Claude-4", "claude"], ["Gemini", "gemini"], ["DeepSeek", "deepseek"], ["grok", "grok"],
    ["qwq", "qwen"], ["moonshot", "kimi"], ["codestral", "mistral"], ["GLM-5", "zai"],
    ["Doubao", "doubao"], ["router/o3-mini", "openai"],
  ]) assert.equal(modelKind({ id, provider: "openai" }), kind, id);
  assert.equal(modelKind({ provider: "anthropic" }), "claude");
  assert.equal(modelKind(), "ai");
});

test("only the last active tool is classified, with a count for parallel calls", () => {
  const tools = [{ get toolName() { assert.fail(); } }, { toolName: "bash", args: { command: "git show secret" } }];
  const session = { getActiveTools: () => tools, get streamingMessage() { assert.fail(); } };
  assert.deepEqual(sessionActivity(session), { kind: "git", count: 2 });
  tools.shift();
  assert.deepEqual(sessionActivity(session), { kind: "git" });
});

test("thinking follows the last block and the streamed model supersedes the session default", () => {
  const content = [{ type: "thinking", thinking: "private" }];
  const session = {
    getActiveTools: () => [], isStreaming: true,
    streamingMessage: { role: "assistant", content, model: "claude", provider: "proxy" },
    startupModel: () => ({ model: { id: "gpt-5" } }),
  };
  assert.deepEqual(sessionActivity(session), { kind: "thinking" });
  content.push({ type: "text" });
  assert.deepEqual(sessionActivity(session), { kind: "claude" });
  session.streamingMessage = undefined;
  assert.deepEqual(sessionActivity(session), { kind: "openai" });
  session.isStreaming = false;
  assert.equal(sessionActivity(session), undefined);
});
