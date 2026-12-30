import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { isBashOutputPathReferencedBySession, isFilePathReferencedBySession } = await jiti.import("./session-file-references.ts");

const sessionId = "11111111-2222-4333-8444-555555555555";

function withLiveSession(t, live) {
  const previous = globalThis.__piSessions;
  globalThis.__piSessions = new Map([[sessionId, { isAlive: () => true, hasBashOutputPath: () => false, ...live }]]);
  t.after(() => { globalThis.__piSessions = previous; });
}

test("the reply being streamed authorizes the files it names, by the transcript's rules", async (t) => {
  withLiveSession(t, { streamingMessage: { role: "assistant", content: [{ type: "text", text: "![chart](/tmp/chart.png)" }] } });
  assert.equal(await isFilePathReferencedBySession("/tmp/chart.png", sessionId), true);
  assert.equal(await isFilePathReferencedBySession("/tmp/other.png", sessionId), false);
  assert.equal(await isFilePathReferencedBySession("/tmp/chart.png", "22222222-2222-4333-8444-555555555555"), false);
});

test("a streamed MCP result authorizes nothing, as in the file", async (t) => {
  withLiveSession(t, { streamingMessage: { role: "toolResult", toolName: "mcp", toolCallId: "c", content: [{ type: "text", text: "/tmp/chart.png" }] } });
  assert.equal(await isFilePathReferencedBySession("/tmp/chart.png", sessionId), false);
});

test("a ! command's output held beside a run is readable from its live session", async (t) => {
  withLiveSession(t, { hasBashOutputPath: (path) => path === "/tmp/pi-bash-1.log" });
  assert.equal(await isBashOutputPathReferencedBySession("/tmp/pi-bash-1.log", sessionId), true);
  assert.equal(await isBashOutputPathReferencedBySession("/tmp/pi-bash-2.log", sessionId), false);
});
