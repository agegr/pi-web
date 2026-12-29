import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// Retry under a failed reply (#2466) is "Edit from here" and Send in one step: the leaf moves
// to the prompt's parent, then the prompt goes out as the user typed it. Nothing else is sent.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useAgentSession } = await jiti.import("./useAgentSession.ts");
const { getDraft, setDraft, clearDraft } = await jiti.import("@/lib/draft-store");
const { deleteSessionViewSnapshot } = await jiti.import("@/lib/session-view-cache");

globalThis.document ??= Object.assign(new EventTarget(), { visibilityState: "visible" });
globalThis.window ??= new EventTarget();

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const settle = async () => { for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve)); };
const failed = { role: "assistant", content: [], stopReason: "error", errorMessage: "503 upstream", timestamp: 2 };

async function setup(t, content, { cancelled = false } = {}) {
  const sources = [];
  const commands = [];
  let context = { messages: [{ role: "user", content, timestamp: 1 }, failed], entryIds: ["u1", "a1"] };
  globalThis.EventSource = class {
    readyState = 0;
    constructor() { sources.push(this); }
    close() { this.readyState = 2; }
  };
  globalThis.fetch = async (url, init = {}) => {
    if (url.startsWith("/api/models")) return json({ models: {}, modelList: [] });
    if (url.startsWith("/api/sessions/R?")) {
      return json({ sessionId: "R", filePath: "/R.jsonl", leafId: null, tree: [], treeFormat: "summary", snapshotRevision: context.entryIds.join(), context: { ...context, oldestEntryId: null, hasMore: false } });
    }
    if (init.body) {
      const command = JSON.parse(init.body);
      if (command.type === "navigate_tree" || command.type === "prompt") commands.push(command);
      if (command.type === "navigate_tree") {
        if (!cancelled) context = { messages: [], entryIds: [] };
        return json({ success: true, data: { cancelled } });
      }
      return json({ success: true, data: null });
    }
    return json({ running: false, state: { isStreaming: false } });
  };
  const hook = renderHook(useAgentSession, {
    session: { id: "R", cwd: "/project", path: "/R.jsonl", name: "R" }, newSessionCwd: null, newSessionDraftKey: null, t: (key) => key,
  });
  t.after(() => {
    hook.unmount();
    clearDraft("R");
    deleteSessionViewSnapshot("R");
  });
  const connect = async () => {
    await settle();
    for (const source of sources) {
      if (source.readyState !== 0) continue;
      source.readyState = 1;
      source.onmessage?.({ data: JSON.stringify({ type: "connected", sessionId: "R", isStreaming: false }) });
    }
    await settle();
    hook.flush();
  };
  await connect();
  return { hook, commands, connect };
}

test("Retry branches from the last prompt and sends it again, leaving the draft alone", async (t) => {
  const { hook, commands, connect } = await setup(t, [{ type: "text", text: "look at this" }, { type: "image", data: "AQID", mimeType: "image/png" }]);
  setDraft("R", { value: "typed meanwhile", images: [] });
  const retries = [hook.result.handleRetry(), hook.result.handleRetry()];
  await connect();
  await Promise.all(retries);
  assert.deepEqual(commands, [
    { type: "navigate_tree", targetId: "u1" },
    { type: "prompt", message: "look at this", images: [{ type: "image", data: "AQID", mimeType: "image/png" }] },
  ], "a double click sends once");
  assert.equal(getDraft("R").value, "typed meanwhile");
});

test("Retry sends an invoked skill as the command that invoked it", async (t) => {
  const skill = '<skill name="review" location="/s/SKILL.md">\nReferences are relative to /s.\n\nBody\n</skill>\n\nthe diff';
  const { hook, commands, connect } = await setup(t, skill);
  const retry = hook.result.handleRetry();
  await connect();
  await retry;
  assert.equal(commands.at(-1).message, "/skill:review the diff");
});

test("Retry sends nothing when the branch cannot move, and the prompt goes to the composer", async (t) => {
  const { hook, commands } = await setup(t, "again please", { cancelled: true });
  await hook.result.handleRetry();
  hook.flush();
  assert.deepEqual(commands.map(({ type }) => type), ["navigate_tree"]);
  assert.equal(hook.result.editEntryId, "u1");
  assert.equal(getDraft("R").value, "again please");
});
