import assert from "node:assert/strict";
import test from "node:test";
import { renderSession } from "./__fixtures__/agent-session-harness.mjs";

const displays = (extensionStatuses, extensionWidgets) => ({ type: "extension_displays", extensionStatuses, extensionWidgets });

// Opening the event stream is what starts an idle-closed runtime again, so the page's
// `/api/sessions/[id]/state` read finds none. The stream says what there is to show.
test("the opening stream shows a resumed session's statuses and widgets, and replaces older ones", async (t) => {
  const env = await renderSession(t, { connect: false, server: { state: () => ({ running: false }) } });
  const connected = { type: "connected", sessionId: "s1", isStreaming: false };
  assert.deepEqual(env.hook.result.extensionStatuses, []);

  const quota = { key: "quota", text: "80% left" };
  const tasks = { key: "tasks", lines: ["1 open"], placement: "aboveEditor" };
  await env.emit(connected, displays([quota, { key: "temp", text: "armed" }], [tasks]));
  assert.deepEqual(env.hook.result.extensionStatuses, [quota, { key: "temp", text: "armed" }]);
  assert.deepEqual(env.hook.result.extensionWidgets, [tasks]);

  // A change after it is applied on top.
  await env.emit({ type: "extension_ui_request", id: "u1", method: "setStatus", statusKey: "temp", statusText: undefined });
  assert.deepEqual(env.hook.result.extensionStatuses, [quota]);

  // Another runtime, without the extension.
  await env.emit(connected, displays([], []));
  assert.deepEqual(env.hook.result.extensionStatuses, []);
  assert.deepEqual(env.hook.result.extensionWidgets, []);
});
