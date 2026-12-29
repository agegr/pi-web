import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// Status items across a session's runtime being closed and made again (#2423), with real
// extensions: `quota` sets its item only when its command runs, never at session_start.
const jiti = createJiti(import.meta.url, { interopDefault: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-statuses-")));
const agentDir = join(root, "agent");
const cwd = join(root, "project");
const quota = join(agentDir, "extensions", "quota.ts");
const saved = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, HOME: process.env.HOME };
Object.assign(process.env, { PI_CODING_AGENT_DIR: agentDir, HOME: root });
mkdirSync(join(agentDir, "extensions"), { recursive: true });
mkdirSync(join(agentDir, "sessions"));
mkdirSync(cwd);
const addQuota = () => writeFileSync(quota, `export default function (pi) {
  pi.registerCommand("quota", { handler: async (args, ctx) => ctx.ui.setStatus("quota", args || undefined) });
}
`);
test.after(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});
const { setRpcSessionTools, startRpcSession } = await jiti.import("./rpc-manager.ts");

let count = 0;
/** An idle session with `quota`'s item set; `reopen()` closes its runtime and makes another. */
async function sessionWithStatus(t) {
  addQuota();
  const id = `01a2c0cd-bc59-7230-88b7-${String(++count).padStart(12, "0")}`;
  const file = join(agentDir, "sessions", `2026-12-29T00-00-00-000Z_${id}.jsonl`);
  const at = "2026-12-29T00:00:00.000Z";
  writeFileSync(file, `${[
    { type: "session", version: 3, id, timestamp: at, cwd },
    { type: "message", id: "a0000001", parentId: null, timestamp: at, message: { role: "user", content: "hi", timestamp: 1 } },
  ].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  const open = async () => (await startRpcSession(id, file, cwd)).session;
  let session = await open();
  t.after(() => session.shutdown());
  const statuses = async () => (await session.send({ type: "get_state" })).extensionStatuses;
  await session.send({ type: "prompt", message: "/quota 80% left" });
  assert.deepEqual(await statuses(), [{ key: "quota", text: "80% left" }]);
  return {
    statuses,
    send: (command) => session.send(command),
    reopen: async () => {
      await session.shutdown();
      session = await open();
    },
    /** The tool preset's own path, which makes the runtime again across the Chat only boundary. */
    setTools: async (toolNames) => {
      const changed = await setRpcSessionTools(id, file, toolNames);
      session = changed.session;
      return changed.recreated;
    },
  };
}

test("an item set by activity is there again after the runtime is made again", async (t) => {
  const chat = await sessionWithStatus(t);
  await chat.reopen();
  assert.deepEqual(await chat.statuses(), [{ key: "quota", text: "80% left" }]);
  await chat.send({ type: "prompt", message: "/quota" });
  await chat.reopen();
  assert.deepEqual(await chat.statuses(), []);
});

test("an item a reload dropped does not come back later", async (t) => {
  const chat = await sessionWithStatus(t);
  await chat.send({ type: "reload" });
  assert.deepEqual(await chat.statuses(), []);
  await chat.reopen();
  assert.deepEqual(await chat.statuses(), []);
});

test("an item does not outlive its extension: removed, or not loaded in Chat only", async (t) => {
  const removed = await sessionWithStatus(t);
  rmSync(quota);
  await removed.reopen();
  assert.deepEqual(await removed.statuses(), []);

  const chatOnly = await sessionWithStatus(t);
  assert.equal(await chatOnly.setTools([]), true);
  assert.deepEqual(await chatOnly.statuses(), []);
  // Its extension loads again, and so does its item.
  await chatOnly.setTools(undefined);
  assert.deepEqual(await chatOnly.statuses(), [{ key: "quota", text: "80% left" }]);
});
