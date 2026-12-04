import assert from "node:assert/strict";
import test from "node:test";
import { jiti, refusal, renderSession } from "./__fixtures__/agent-session-harness.mjs";

// A message's "New session" copies the branch up to that message, and the new
// session's composer starts with the message, as pi's /fork leaves it in the
// editor. handleFork writes that draft under the new session's id before the
// switch, so the composer that mounts for it finds the draft; a fork an
// extension cancelled, or one that failed, writes none.

const { clearDraft, getDraft } = await jiti.import("@/lib/draft-store");

const DRAFT = { value: "Try it again", images: [{ data: "aW1n", mimeType: "image/png" }] };

async function fork(t, reply) {
  // What the new session's composer finds as the switch happens.
  const events = [];
  t.after(() => clearDraft("copy"));
  const session = await renderSession(t, {
    session: { id: "source", cwd: "/project", path: "/source.jsonl", name: "source" },
    props: { onSessionForked: (id) => events.push(["switch", id, getDraft(id)]) },
    server: { commands: { fork: reply } },
  });
  await session.hook.result.handleFork("entry-1", DRAFT);
  await session.step();
  const forks = session.commands().filter((command) => command.type === "fork");
  return { events, forks, notices: session.notices() };
}

test("a message's fork writes the message as the new session's draft before switching to it", async (t) => {
  const { events, forks } = await fork(t, () => ({ newSessionId: "copy" }));
  assert.deepEqual(forks, [{ sid: "source", type: "fork", entryId: "entry-1" }]);
  assert.deepEqual(events, [["switch", "copy", DRAFT]]);
});

test("a cancelled fork writes no draft", async (t) => {
  const { events } = await fork(t, () => ({ cancelled: true, newSessionId: "copy" }));
  assert.deepEqual(events, []);
  assert.equal(getDraft("copy"), null);
});

test("a failed fork writes no draft and reports the error", async (t) => {
  t.mock.method(console, "error", () => {});
  const { events, notices } = await fork(t, () => refusal("Entry not found"));
  assert.deepEqual(events, []);
  assert.equal(getDraft("copy"), null);
  assert.deepEqual(notices, [{ type: "error", message: "Entry not found" }]);
});
