import assert from "node:assert/strict";
import test from "node:test";
import { deferred, refusal, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// `/compact` must not hold the composer hostage. runBuiltinCommand keeps the
// composer's <fieldset> disabled until the builtin command resolves, and a
// manual compaction is a blocking POST for the whole compaction, so awaiting it
// in the command handler left the input box dead until a remount. The command
// completes at once and runs the compaction detached (the Compact button's
// handleCompact), which reports itself: Compacting status, Stop compaction,
// result banner, error.

async function setup(t, { session, props = {} } = {}) {
  const restored = [];
  // The compact POST blocks for the whole compaction, as the real one does.
  const compaction = deferred();
  // The session read after the compaction, held so the test can look in between.
  const reads = [];
  const chatInputRef = { current: { prependText: (text) => restored.push(text), rekeyDraft() {} } };
  const harness = await renderSession(t, {
    ...(session === undefined ? {} : { session }),
    props: { chatInputRef, ...props },
    server: { commands: { compact: () => compaction.promise } },
  });
  harness.server.read = (sid) => {
    const read = deferred();
    reads.push({ sid, resolve: () => read.resolve(sessionRead(sid)) });
    return read.promise;
  };
  const compacts = () => harness.commands().filter((command) => command.type === "compact");
  return { ...harness, restored, reads, compacts, compaction };
}

test("/compact completes at once and runs the compaction detached", async (t) => {
  const { hook, emit, step, notices, compacts, compaction, reads } = await setup(t);
  // An earlier compaction's banner is still up.
  await emit({ type: "compaction_end", reason: "threshold", result: { tokensBefore: 9, estimatedTokensAfter: 3 } });
  for (const read of reads.splice(0)) read.resolve();
  await step();
  assert.deepEqual(hook.result.compactResult, { reason: "threshold", tokensBefore: 9, estimatedTokensAfter: 3 });

  // The compact POST never resolves within this await: the command must still return.
  assert.deepEqual(await hook.result.handleBuiltinSlashCommand("/compact"), { handled: true, action: "compact" });
  await step();
  // No completion notice: the compaction's own UI is the answer.
  assert.deepEqual(notices(), []);
  // The detached compaction started and holds the Compacting state meanwhile.
  assert.equal(hook.result.isCompacting, true);
  assert.deepEqual(compacts().map((command) => command.type), ["compact"]);
  // The reset at the start.
  assert.equal(hook.result.compactResult, null);

  compaction.resolve({ tokensBefore: 10, estimatedTokensAfter: 4 });
  await step();
  // The compaction's own result banner.
  assert.deepEqual(hook.result.compactResult, { reason: "manual", tokensBefore: 10, estimatedTokensAfter: 4 });
  // The compacted history is read again, and the compaction waits for that read.
  assert.deepEqual(reads.map((read) => read.sid), ["s1"]);
  assert.equal(hook.result.isCompacting, true);
  assert.equal(hook.result.loading, false,
    "refreshing the compacted history must not unmount the focused composer with a loading screen");
  reads[0].resolve();
  await step();
  assert.equal(hook.result.isCompacting, false);
  assert.equal(hook.result.loading, false);
});

test("/compact passes its instructions to the detached compaction", async (t) => {
  const { hook, step, compacts, compaction, reads } = await setup(t);
  assert.deepEqual(await hook.result.handleBuiltinSlashCommand("/compact keep the tests"), { handled: true, action: "compact" });
  await step();
  assert.equal(compacts()[0].customInstructions, "keep the tests");
  compaction.resolve({});
  await step();
  for (const read of reads) read.resolve();
  await step();
});

test("a compaction drops instructions that are not a string", async (t) => {
  const { hook, step, compacts, compaction, reads } = await setup(t);
  // A button bound straight to the handler passed the React click event as the
  // compaction's instructions. The event is not JSON-serializable, so the POST
  // failed with "Converting circular structure to JSON" instead of compacting.
  void hook.result.handleCompact({ target: { tagName: "BUTTON" } });
  await step();
  assert.equal(compacts()[0].customInstructions, undefined);
  compaction.resolve({});
  await step();
  for (const read of reads) read.resolve();
  await step();
});

test("/compact gives its instructions back when the compaction fails", async (t) => {
  const { hook, step, restored, compaction } = await setup(t);
  await hook.result.handleBuiltinSlashCommand("/compact keep the tests");
  await step();
  compaction.resolve(refusal("Nothing to compact (session too small)"));
  await step();
  assert.equal(hook.result.compactError, "Nothing to compact (session too small)");
  assert.equal(hook.result.isCompacting, false);
  assert.deepEqual(restored, ["/compact keep the tests"]);
});

// A fresh composer's session gets its sidebar row once the read after a command
// finds it (promoteNewSession), as after its first prompt. Before loadSession said
// what its read came to, a successful read without the state answered null, and
// neither /compact nor /name promoted the session.
test("a fresh composer's /compact gives its new session a sidebar row", async (t) => {
  const created = [];
  const { hook, step, compaction, reads } = await setup(t, { session: null, props: { onSessionCreated: (row) => created.push(row.id) } });
  await hook.result.handleBuiltinSlashCommand("/compact");
  await step();
  compaction.resolve({ tokensBefore: 10, estimatedTokensAfter: 4 });
  await step();
  for (const read of reads) read.resolve();
  await step();
  assert.deepEqual(created, ["s1"]);
});

test("a fresh composer's /name gives its new session a sidebar row", async (t) => {
  const created = [];
  const { hook, step } = await renderSession(t, {
    session: null,
    props: { chatInputRef: { current: { rekeyDraft() {} } }, onSessionCreated: (row) => created.push(row.id) },
    server: { commands: { set_session_name: () => null } },
  });
  // A command needs the session: a fresh composer starts it first (ensure_session).
  const result = await hook.result.handleBuiltinSlashCommand("/name Plans");
  await step();
  assert.deepEqual(result, { handled: true, message: "Session renamed to Plans" });
  assert.deepEqual(created, ["s1"]);
});

test("a read that does not find the session promotes nothing", async (t) => {
  const created = [];
  const { hook, step, server } = await renderSession(t, {
    session: null,
    props: { chatInputRef: { current: { rekeyDraft() {} } }, onSessionCreated: (row) => created.push(row.id) },
    server: { commands: { set_session_name: () => null } },
  });
  server.read = () => new Response("", { status: 404 });
  await hook.result.handleBuiltinSlashCommand("/name Plans");
  await step();
  assert.deepEqual(created, []);
});
