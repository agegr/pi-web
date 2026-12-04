import assert from "node:assert/strict";
import test from "node:test";
import { jiti, renderHook, renderSession } from "./__fixtures__/agent-session-harness.mjs";

// A session's wrapper tells its startup issues to every stream it opens, under the same ids
// (lib/rpc-manager.ts); the page shows each once. The requests go through useExtensionUi,
// rendered on the hook shim; an extension_error event goes down the stream of the rendered
// session hook.

const { useExtensionUi } = await jiti.import("../useExtensionUi.ts");

function setup() {
  const notices = [];
  const addNotice = (notice) => notices.push(notice);
  const hook = renderHook(useExtensionUi, { sessionIdRef: { current: "s1" }, addNotice });
  return { notices, handleRequest: (request) => hook.result.handleExtensionUiRequest(request) };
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

test("an extension error names its extension as pi's TUI does", async (t) => {
  const { emit, notices } = await renderSession(t);
  await emit({ type: "extension_error", extensionPath: "/ext/a.js", event: "turn_start", error: "boom" });
  await emit({ type: "extension_error", event: "turn_start" });
  assert.deepEqual(notices().map((item) => item.message), ["Extension \"/ext/a.js\" error: boom", "Extension command failed"]);
});
