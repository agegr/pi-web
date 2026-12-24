import assert from "node:assert/strict";
import test from "node:test";
import { jiti, refusal, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// A session read that gets no answer (a page back before the network, a server restarting) keeps the
// chat on screen, and it is read again once the stream has the server. The error takes the chat's
// place only when Pi Web did answer, or while nothing of the session shows yet.

const { HIDDEN_PAGE_GRACE_MS } = await jiti.import("../usePageHidden.ts");

const user = (text) => ({ role: "user", content: text, timestamp: 1 });
const history = (...texts) => (sid) => sessionRead(sid, { context: { messages: texts.map(user), entryIds: texts.map((_, index) => `e${index}`) } });
const offline = () => { throw new TypeError("Failed to fetch"); };
const setVisibility = (state) => {
  document.visibilityState = state;
  document.dispatchEvent(new Event("visibilitychange"));
};

async function setup(t, options) {
  // The page logs what a kept chat does not show.
  t.mock.method(console, "error", () => {});
  const session = await renderSession(t, options);
  const reads = () => session.requests.filter((request) => request.url.startsWith("/api/sessions/s1?")).length;
  const shown = () => session.hook.result.messages.map((message) => message.content);
  return { ...session, reads, shown };
}

for (const [name, failure] of [["no network", offline], ["a proxy's 502", () => refusal("Bad Gateway", 502)]]) {
  test(`a page back before the server answers keeps its chat (${name}), and reads again once the stream connects`, async (t) => {
    const state = await setup(t, { server: { read: history("first") } });
    assert.deepEqual(state.shown(), ["first"]);
    // Hidden past the grace: the idle stream is let go.
    setVisibility("hidden");
    await state.tick(HIDDEN_PAGE_GRACE_MS);
    assert.equal(state.open().length, 0);

    state.server.read = failure;
    const before = state.reads();
    setVisibility("visible");
    await state.step();
    assert.equal(state.reads(), before + 1, "the return reads at once");
    assert.equal(state.hook.result.error, null);
    assert.deepEqual(state.shown(), ["first"], "the chat stays");

    state.server.read = history("first", "missed");
    await state.emit({ type: "connected", sessionId: "s1", isStreaming: false });
    assert.equal(state.reads(), before + 2);
    assert.deepEqual(state.shown(), ["first", "missed"], "what was missed shows by itself");
    await state.emit({ type: "connected", sessionId: "s1", isStreaming: false });
    assert.equal(state.reads(), before + 2, "once");
  });
}

test("a read that fails only after the stream connected is tried again a moment later", async (t) => {
  const state = await setup(t, { server: { read: history("first") } });
  setVisibility("hidden");
  await state.tick(HIDDEN_PAGE_GRACE_MS);
  let fail;
  state.server.read = () => new Promise((_, reject) => { fail = () => reject(new TypeError("Failed to fetch")); });
  const before = state.reads();
  setVisibility("visible");
  await state.step();
  // The stream found the server on a connection of its own; the read hangs on the dead one.
  await state.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  state.server.read = history("first", "missed");
  fail();
  await state.step();
  assert.equal(state.reads(), before + 1);
  assert.deepEqual(state.shown(), ["first"]);
  await state.tick(1_000);
  assert.equal(state.reads(), before + 2);
  assert.deepEqual(state.shown(), ["first", "missed"]);
});

test("a read Pi Web answered shows its error, and is not repeated", async (t) => {
  for (const [read, message] of [
    [() => refusal("no", 401), /HTTP 401/],
    [() => refusal("no", 500), /HTTP 500/],
    // The page failing on what it was sent is no lost connection either.
    [(sid) => ({ ...sessionRead(sid), context: null }), /TypeError/],
  ]) {
    const state = await setup(t, { server: { read: history("first") } });
    setVisibility("hidden");
    await state.tick(HIDDEN_PAGE_GRACE_MS);
    state.server.read = read;
    const before = state.reads();
    setVisibility("visible");
    await state.step();
    await state.emit({ type: "connected", sessionId: "s1", isStreaming: false });
    await state.tick(60_000);
    assert.equal(state.reads(), before + 1);
    assert.match(state.hook.result.error, message);
    await state.teardown();
  }
});

test("a first read that fails shows the error until a read after the stream connects answers", async (t) => {
  const state = await setup(t, { connect: false, server: { read: offline } });
  assert.match(state.hook.result.error, /Failed to fetch/);
  assert.equal(state.reads(), 1);

  // Reads that keep failing while the stream stays up: two per stream, no loop.
  await state.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  assert.equal(state.reads(), 2);
  await state.tick(1_000);
  assert.equal(state.reads(), 3);
  await state.tick(60_000);
  assert.equal(state.reads(), 3);
  assert.match(state.hook.result.error, /Failed to fetch/);

  state.server.read = history("hello");
  state.open().at(-1).onerror();
  await state.tick(10_000);
  await state.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  assert.equal(state.reads(), 4);
  assert.equal(state.hook.result.error, null);
  assert.equal(state.hook.result.loading, false);
  assert.deepEqual(state.shown(), ["hello"]);
});

test("an empty session's chat stays when a later read fails", async (t) => {
  const state = await setup(t, { server: { read: history() } });
  setVisibility("hidden");
  await state.tick(HIDDEN_PAGE_GRACE_MS);
  state.server.read = offline;
  setVisibility("visible");
  await state.step();
  assert.equal(state.hook.result.error, null);
  assert.notEqual(state.hook.result.data, null);
});
