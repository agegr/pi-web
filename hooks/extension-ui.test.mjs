import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// useExtensionUi: what a session's extensions put in the page through `ctx.ui`, and how
// the session hook's stream and state reads move it.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useExtensionUi } = await jiti.import("./useExtensionUi.ts");

function setup() {
  const attention = [];
  const hook = renderHook(useExtensionUi, {
    sessionIdRef: { current: "s1" },
    addNotice() {},
    onAttentionNeeded: (request) => attention.push(request.id),
  });
  // A state change made outside a render shows at the next one.
  const ui = () => { hook.flush(); return hook.result; };
  const request = (fields) => ui().handleExtensionUiRequest({ type: "extension_ui_request", ...fields });
  return { ui, request, attention };
}

const dialog = (id) => ({ id, method: "confirm", title: id, message: "" });
const custom = (id, webCard) => ({ id, method: "custom", lines: [], ...(webCard ? { webCard } : {}) });

test("dialogs wait in a queue, its head on screen", () => {
  const { ui, request, attention } = setup();
  request(dialog("d1"));
  request(dialog("d2"));
  // A reconnect replays a request still waiting.
  request(dialog("d1"));
  assert.equal(ui().extensionDialog.id, "d1");
  assert.equal(ui().waitingExtensionDialogCount, 1);
  assert.equal(ui().openExtensionUiCount, 2);
  assert.deepEqual(attention, ["d1", "d2", "d1"]);
  ui().removeExtensionDialog("d1");
  assert.equal(ui().extensionDialog.id, "d2");
  assert.equal(ui().waitingExtensionDialogCount, 0);
});

test("a tool call's web card waits in its card until it falls back to the panel", () => {
  const { ui, request } = setup();
  request(custom("plain"));
  request(custom("tool", { toolCallId: "call-1" }));
  request(custom("game", { placement: "panel" }));
  request(custom("float", { placement: "float" }));
  assert.deepEqual([...ui().webCardWaits], [["call-1", { requestId: "tool" }]]);
  assert.deepEqual(ui().waitingCustomUis.map((item) => item.id), ["plain", "float"]);
  assert.deepEqual(ui().longLivedCustomUis.map((item) => item.id), ["game"]);
  ui().fallBackWebCard("tool");
  assert.deepEqual([...ui().webCardWaits], []);
  assert.deepEqual(ui().waitingCustomUis.map((item) => item.id), ["plain", "tool", "float"]);
  request({ ...custom("plain"), closed: true });
  assert.deepEqual(ui().waitingCustomUis.map((item) => item.id), ["tool", "float"]);
});

test("a nested call's web card wait carries the tool and arguments it was claimed with", () => {
  const { ui, request } = setup();
  const nestedTool = { name: "ask_user", args: { question: "Pick one" } };
  request(custom("nested", { toolCallId: "call-1/1", nestedTool }));
  assert.deepEqual(ui().webCardWaits.get("call-1/1"), { requestId: "nested", nestedTool });
});

test("only a question holds the composer's messages: not a panel a command opened, nor a passive overlay", () => {
  const { ui, request } = setup();
  assert.equal(ui().awaitsAnswer, false);
  request({ ...custom("viewer"), besideRun: true });
  request({ ...custom("game", { placement: "panel" }), besideRun: true });
  assert.equal(ui().awaitsAnswer, false);
  request(custom("tool", { toolCallId: "call-1" }));
  assert.equal(ui().awaitsAnswer, true, "a tool's web card");
  ui().fallBackWebCard("tool");
  assert.equal(ui().awaitsAnswer, true, "and the panel it falls back to");
  request({ ...custom("tool"), closed: true });
  assert.equal(ui().awaitsAnswer, false);
  // A command's own dialog asks as well.
  request(dialog("d1"));
  assert.equal(ui().awaitsAnswer, true);
  ui().removeExtensionDialog("d1");
  assert.equal(ui().awaitsAnswer, false);
});

test("a reconnect keeps only the requests the server still holds and renews the cards", () => {
  const { ui, request } = setup();
  request(dialog("d1"));
  request(dialog("d2"));
  request(custom("c1"));
  const revision = ui().webCardsRevision;
  ui().extensionUiConnected(["d2"]);
  assert.equal(ui().webCardsRevision, revision + 1);
  assert.equal(ui().extensionDialog.id, "d2");
  assert.equal(ui().openExtensionUiCount, 1);
  // A stream that names nothing keeps them all.
  ui().extensionUiConnected(undefined);
  assert.equal(ui().openExtensionUiCount, 1);
  assert.equal(ui().webCardsRevision, revision + 2);
});

test("a replaced runtime drops its requests and fallbacks", () => {
  const { ui, request } = setup();
  request(dialog("d1"));
  request(custom("tool", { toolCallId: "call-1" }));
  ui().fallBackWebCard("tool");
  ui().dropExtensionUiRequests();
  assert.equal(ui().openExtensionUiCount, 0);
  assert.equal(ui().webCardFallbacks.size, 0);
});

test("a state's statuses and widgets replace what is shown; an absent field leaves it", () => {
  const { ui, request } = setup();
  request({ id: "s", method: "setStatus", statusKey: "build", statusText: "ok" });
  request({ id: "w", method: "setWidget", widgetKey: "w1", widgetLines: ["line"] });
  assert.deepEqual(ui().extensionStatuses, [{ key: "build", text: "ok" }]);
  assert.equal(ui().extensionWidgets.length, 1);
  ui().applyExtensionDisplays({ extensionStatuses: [{ key: "lint", text: "2" }] });
  assert.deepEqual(ui().extensionStatuses, [{ key: "lint", text: "2" }]);
  assert.equal(ui().extensionWidgets.length, 1);
  ui().applyExtensionDisplays({ extensionStatuses: null, extensionWidgets: [] });
  assert.deepEqual(ui().extensionStatuses, []);
  assert.deepEqual(ui().extensionWidgets, []);
  ui().applyExtensionDisplays(undefined);
  assert.deepEqual(ui().extensionStatuses, []);
});

test("connected display sync merges live status and widget updates without touching footer or header", () => {
  const { ui, request } = setup();
  ui().applyExtensionDisplays({ extensionFooter: ["44-col footer"], extensionHeader: ["header"] });
  const seq = ui().beginConnectedExtensionDisplays();
  request({ id: "s1", method: "setStatus", statusKey: "live", statusText: "fresh" });
  request({ id: "s2", method: "setStatus", statusKey: "cleared", statusText: undefined });
  request({ id: "w1", method: "setWidget", widgetKey: "w1", widgetLines: ["live widget"] });
  ui().syncConnectedExtensionDisplays({
    extensionStatuses: [
      { key: "remembered", text: "80% left" },
      { key: "cleared", text: "stale" },
      { key: "live", text: "older" },
    ],
    extensionWidgets: [
      { key: "w1", lines: ["older widget"], placement: "aboveEditor" },
      { key: "w2", lines: ["kept widget"], placement: "belowEditor" },
    ],
  }, seq);
  ui().endConnectedExtensionDisplays(seq);

  assert.deepEqual(ui().extensionStatuses, [
    { key: "remembered", text: "80% left" },
    { key: "live", text: "fresh" },
  ]);
  assert.deepEqual(ui().extensionWidgets, [
    { key: "w1", lines: ["live widget"], placement: "aboveEditor" },
    { key: "w2", lines: ["kept widget"], placement: "belowEditor" },
  ]);
  assert.deepEqual(ui().extensionFooter, ["44-col footer"]);
  assert.deepEqual(ui().extensionHeader, ["header"]);

  // A new connection or runtime drop invalidates an earlier seq.
  const stale = ui().beginConnectedExtensionDisplays();
  ui().extensionUiConnected([]);
  ui().syncConnectedExtensionDisplays({ extensionStatuses: [{ key: "quota", text: "stale" }] }, stale);
  ui().endConnectedExtensionDisplays(stale);
  assert.deepEqual(ui().extensionStatuses, [
    { key: "remembered", text: "80% left" },
    { key: "live", text: "fresh" },
  ]);
});

test("a reconnect sends the footer's columns again, for a runtime that started over at 92", async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ success: true, data: null }));
  };
  try {
    const { ui } = setup();
    // No footer reported yet: a connect sends nothing.
    ui().extensionUiConnected([]);
    await ui().resizeExtensionFooter(44);
    ui().extensionUiConnected([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(sent, [
      { type: "extension_footer_resize", columns: 44 },
      { type: "extension_footer_resize", columns: 44 },
    ]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
