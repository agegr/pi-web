import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";
import ts from "typescript";
import * as reactShim from "../hooks/__fixtures__/react-hook-shim.mjs";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const prefetch = await jiti.import("@/lib/session-view-prefetch");
const source = await readFile(new URL("./SessionChatPanel.tsx", import.meta.url), "utf8");

// The panel on the hook shim, with the chat and the strings stubbed: `result` is the element it returns.
const ChatWindow = () => null;
const modules = {
  react: reactShim,
  "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  "./ChatWindow": { ChatWindow },
  "@/hooks/useI18n": { useI18n: () => ({ t: (key) => key }) },
  "@/lib/session-view-prefetch": prefetch,
};
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});
const exported = {};
new Function("require", "exports", outputText)((id) => {
  assert.ok(id in modules, `unexpected import ${id}`);
  return modules[id];
}, exported);

test("a side tab asks for its session's row with the lightest read, not the whole session", async (t) => {
  const info = { id: "side 1", cwd: "/project", path: "/side.jsonl", name: "Side" };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(new URL(url, "http://localhost"));
    return Response.json({ info, context: { messages: [] } });
  });
  const hook = reactShim.renderHook(exported.SessionChatPanel, { sessionId: info.id, running: false });
  t.after(() => hook.unmount());
  for (let index = 0; index < 5; index++) await new Promise((resolve) => setImmediate(resolve));
  hook.flush();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].pathname, "/api/sessions/side%201");
  assert.deepEqual(Object.fromEntries(requests[0].searchParams), {
    deferThinking: "1", deferMedia: "1", deferUploads: "1", tree: "summary", tail: "1",
  });
  assert.equal(hook.result.type, ChatWindow);
  assert.deepEqual(hook.result.props.session, info);
});
