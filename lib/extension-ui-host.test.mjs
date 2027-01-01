import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { ExtensionUiHost } = await jiti.import("./extension-ui-host.ts");

function host(sessionId, overrides = {}) {
  return new ExtensionUiHost({
    sessionId: () => sessionId,
    cwd: () => "/tmp",
    emit: () => {},
    isAlive: () => true,
    getAllTools: () => [],
    toolNameOfCall: () => undefined,
    nestedToolCall: () => undefined,
    commandScope: () => undefined,
    isCommandsOwnUi: () => false,
    rememberWebCards: false,
    ...overrides,
  });
}

test("status items survive the session runtime being re-created", () => {
  const first = host("status-recreate");
  first.createExtensionUiContext().setStatus("quota", "80% left");
  assert.deepEqual(host("status-recreate").getExtensionStatuses(), [{ key: "quota", text: "80% left" }]);
  assert.deepEqual(host("other-session").getExtensionStatuses(), []);

  const second = host("status-recreate");
  second.createExtensionUiContext().setStatus("quota", undefined);
  assert.deepEqual(host("status-recreate").getExtensionStatuses(), []);
});

test("a card's answer survives done() from the last page's onClose", async () => {
  const opened = Promise.withResolvers();
  const sourceInfo = { origin: "package", baseDir: import.meta.dirname, path: import.meta.filename };
  let claim;
  const ui = host("card-answer", {
    webPlugins: { onClaim(handler) { claim = handler; } },
    commandScope: () => ({ command: { sourceInfo }, release: opened.resolve }),
    isCommandsOwnUi: () => true,
  });
  let pages = 0;
  const result = ui.createExtensionUiContext().custom((_tui, _theme, _keys, done) => {
    claim({
      entry: "./card.js",
      placement: "panel",
      onConnect() {
        pages += 1;
        return { onClose() { if (--pages === 0) done(undefined); } };
      },
    });
    return { render: () => [] };
  });
  await opened.promise;
  const [id] = ui.pendingUiRequests.keys();
  for (const page of ["a", "b"]) {
    assert.ok(ui.connectCardChannel(id, page.repeat(32), new AbortController().signal));
  }
  assert.equal(pages, 2);

  ui.takeCustomUiInput({ type: "custom_ui_result", id, value: "chosen" });
  assert.equal(pages, 0);
  assert.equal(ui.pendingUiRequests.size, 0);
  assert.equal(await result, "chosen");
});

test("disposing a cancelled custom UI cannot give it an answer", async () => {
  const opened = Promise.withResolvers();
  const ui = host("custom-cancel", { emit: opened.resolve });
  let disposals = 0;
  const result = ui.createExtensionUiContext().custom((_tui, _theme, _keys, done) => ({
    render: () => ["Choose"],
    dispose() { disposals += 1; done("fallback"); },
  }));
  await opened.promise;
  ui.cancelExtensionUi();
  assert.equal(disposals, 1);
  assert.equal(await result, undefined);
});
