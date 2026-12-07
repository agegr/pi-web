import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-terminal-route-agent-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { POST } = await jiti.import("./route.ts");

test.after(() => rm(agentDir, { recursive: true, force: true }));

test("a deleted folder is refused with the typed cwd-missing body, not a 500 naming the OS error", async (t) => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "pi-web-terminal-route-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const gone = path.join(parent, "deleted-project");

  const response = await POST(new Request("http://localhost/api/terminal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: gone }),
  }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: `Directory does not exist: ${gone}`,
    reason: "cwd-missing",
    cwd: gone,
  });
});

test("GET lists each terminal in creation order with its open streams and exit; a terminated one, or one no page has attached to yet, is not listed", async (t) => {
  const { GET } = await jiti.import("./route.ts");
  const manager = await jiti.import("../../../lib/terminal-manager.ts");
  const before = new Set(manager.listTerminals().map((entry) => entry.id));
  const first = manager.createTerminal(process.cwd(), 80, 24);
  const second = manager.createTerminal(os.tmpdir(), 80, 24);
  t.after(() => { manager.killTerminal(first, true); manager.killTerminal(second, true); });
  const creating = manager.createTerminal(process.cwd(), 80, 24);
  t.after(() => manager.killTerminal(creating, true));
  manager.subscribeTerminal(first, () => {}).unsubscribe();
  const stream = manager.subscribeTerminal(second, () => {});
  t.after(() => stream.unsubscribe());
  const list = async () => (await (await GET()).json()).terminals.filter((entry) => !before.has(entry.id));
  assert.deepEqual(await list(), [
    { id: first, cwd: process.cwd(), attached: 0, exited: false },
    { id: second, cwd: os.tmpdir(), attached: 1, exited: false },
  ]);
  manager.killTerminal(first, true);
  assert.deepEqual((await list()).map((entry) => entry.id), [second]);
});
