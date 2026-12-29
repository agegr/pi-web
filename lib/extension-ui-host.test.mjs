import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { ExtensionUiHost } = await jiti.import("./extension-ui-host.ts");

function host(sessionId) {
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
