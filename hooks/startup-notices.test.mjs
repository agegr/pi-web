import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import ts from "typescript";
import { extensionErrorMessage } from "../lib/startup-issues.ts";

// A session's wrapper tells its startup issues to every stream it opens, under the same ids
// (lib/rpc-manager.ts); the page shows each once. The requests go through useExtensionUi,
// rendered on the hook shim; the extension_error case is useAgentSession's own code, taken
// from its source, against stubbed state.

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useExtensionUi } = await jiti.import("./useExtensionUi.ts");

const hookSource = (await readFile(new URL("./useAgentSession.ts", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const hookFile = ts.createSourceFile("useAgentSession.ts", hookSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const nodes = [];
(function visit(node) { nodes.push(node); ts.forEachChild(node, visit); })(hookFile);

const transpile = (code) => ts.transpileModule(code, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText.trim().replace(/;$/, "");

const extensionErrorCase = nodes.find((node) => ts.isCaseClause(node) && node.expression.getText(hookFile) === "\"extension_error\"");
assert.ok(extensionErrorCase, "missing case extension_error");
const compiledEventCase = new Function("scope", `with (scope) { return ${transpile(`((event) => { switch (event.type) { ${extensionErrorCase.getText(hookFile)} } })`)}; }`);

function setup() {
  const notices = [];
  const addNotice = (notice) => notices.push(notice);
  const hook = renderHook(useExtensionUi, { sessionIdRef: { current: "s1" }, addNotice });
  const scope = { addNotice, extensionErrorMessage };
  return { notices, handleRequest: (request) => hook.result.handleExtensionUiRequest(request), handleEvent: compiledEventCase(scope) };
}

test("a startup notice a stream replays shows once on the page", () => {
  const { notices, handleRequest } = setup();
  const notice = { type: "extension_ui_request", id: "startup-1", method: "notify", notifyType: "error", message: "Failed to load extension: boom" };
  handleRequest(notice);
  // The stream reconnected, or the page came back to the session.
  handleRequest({ ...notice });
  handleRequest({ ...notice, id: "other" });
  assert.deepEqual(notices.map((item) => item.id), ["startup-1", "other"]);
});

test("an extension error names its extension as pi's TUI does", () => {
  const { notices, handleEvent } = setup();
  handleEvent({ type: "extension_error", extensionPath: "/ext/a.js", event: "turn_start", error: "boom" });
  handleEvent({ type: "extension_error", event: "turn_start" });
  assert.deepEqual(notices.map((item) => item.message), ["Extension \"/ext/a.js\" error: boom", "Extension command failed"]);
});
