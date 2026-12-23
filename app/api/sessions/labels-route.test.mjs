import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const agentDir = await mkdtemp(join(tmpdir(), "pi-web-labels-agent-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET: getSession } = await jiti.import("./[id]/route.ts");
const { cacheSessionPath, invalidateSessionPathCache } = await jiti.import("../../../lib/session-reader.ts");

test.after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const read = async (id, query = "") => {
  const response = await getSession(
    new Request(`http://localhost/api/sessions/${id}${query}`),
    { params: Promise.resolve({ id }) },
  );
  assert.equal(response.status, 200);
  return response.json();
};

/** u1 → a1, then two branches: u2 → a2 and u3 → a3. */
function branchedSessionOnDisk(t) {
  const manager = SessionManager.create(agentDir);
  const ids = {};
  ids.u1 = manager.appendMessage({ role: "user", content: "question", timestamp: 1 });
  ids.a1 = manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 2 });
  ids.u2 = manager.appendMessage({ role: "user", content: "first follow-up", timestamp: 3 });
  ids.a2 = manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "first reply" }], timestamp: 4 });
  manager.branch(ids.a1);
  ids.u3 = manager.appendMessage({ role: "user", content: "second follow-up", timestamp: 5 });
  ids.a3 = manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "second reply" }], timestamp: 6 });
  const id = manager.getSessionId();
  cacheSessionPath(id, manager.getSessionFile());
  t.after(() => invalidateSessionPathCache(id));
  return { manager, id, ids };
}

test("a session with no labels sends no labels field", async (t) => {
  const { id } = branchedSessionOnDisk(t);
  assert.equal("labels" in await read(id), false);
  assert.equal("labels" in await read(id, "?tree=summary"), false);
});

test("the session read carries the live labels beside the tree, whichever tree it sends", async (t) => {
  const { manager, id, ids } = branchedSessionOnDisk(t);
  manager.appendLabelChange(ids.u2, "old");
  manager.appendLabelChange(ids.u1, "start");
  manager.appendLabelChange(ids.u2, "on the other branch");
  manager.appendLabelChange(ids.a3, "cleared");
  manager.appendLabelChange(ids.a3, undefined);
  const expected = { [ids.u1]: "start", [ids.u2]: "on the other branch" };

  const full = await read(id);
  assert.deepEqual(full.labels, expected);
  const summary = await read(id, "?tree=summary");
  assert.equal(summary.treeFormat, "summary");
  assert.deepEqual(summary.labels, expected);

  // The tree alone loses them: u2 is folded into its chain, and the summary keeps no label.
  const summaryText = JSON.stringify(summary.tree);
  assert.ok(!summaryText.includes("on the other branch"));
  assert.ok(!summaryText.includes(`"id":"${ids.u2}"`));
});
