import assert from "node:assert/strict";
import test from "node:test";
import { renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// `/clone` asks pi's `session_before_fork` handlers, as pi's /clone does. A handler's
// cancel (`byExtension`) says nothing more, as in pi; only the server's own refusal of
// an empty or unsaved session is reported. These tests render the session hook and
// answer its clone request.

async function clone(t, reply) {
  const forked = [];
  const session = await renderSession(t, {
    props: { onSessionForked: (id) => forked.push(id) },
    // The branch on screen ends at leaf-1: the copy is taken from there.
    server: { read: (sid) => sessionRead(sid, { leafId: "leaf-1" }), commands: { clone: () => reply } },
  });
  const result = await session.hook.result.handleBuiltinSlashCommand("/clone");
  await session.step();
  const clones = session.commands().filter((command) => command.type === "clone");
  return { result, clones, notices: session.notices(), forked };
}

test("a /clone a session_before_fork handler cancelled says nothing and opens no copy", async (t) => {
  const { result, clones, notices, forked } = await clone(t, { cancelled: true, byExtension: true });
  assert.deepEqual(result, { handled: true });
  assert.deepEqual(clones, [{ sid: "s1", type: "clone", leafId: "leaf-1" }]);
  assert.deepEqual(notices, []);
  assert.deepEqual(forked, []);
});

test("/clone of an empty or unsaved session is still reported", async (t) => {
  const { result, notices, forked } = await clone(t, { cancelled: true });
  assert.deepEqual(result, { handled: true, error: "Cannot clone an empty or unsaved session" });
  assert.deepEqual(notices, [{ type: "error", message: "Cannot clone an empty or unsaved session" }]);
  assert.deepEqual(forked, []);
});

test("/clone opens the copy", async (t) => {
  const { result, forked } = await clone(t, { cancelled: false, newSessionId: "session-2" });
  assert.deepEqual(result, { handled: true, message: "Cloned current session branch" });
  assert.deepEqual(forked, ["session-2"]);
});
