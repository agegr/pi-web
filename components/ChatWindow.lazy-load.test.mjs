import assert from "node:assert/strict";
import test from "node:test";

const { forgetRequestedCursor, loadOlderHistoryPage, messagesAddedAbove, onHistorySentinel } = await import("../lib/chat-lazy-load.ts");

// Mounts the observer effect with the given history state; `reachTop()` is the
// sentinel coming into view, `render(cursor)` the next cursor rendering.
function mount({ hasEarlierMessages, landed = true }) {
  const calls = { loads: [], anchors: 0 };
  const context = {
    loadingOlderRef: { current: false }, requestedCursorRef: { current: null },
    hasEarlierMessages, historyCursor: "older", session: { id: "a" }, sessionIdRef: { current: "a" }, activeLeafId: "leaf",
    loadContext: (...args) => { calls.loads.push(args); return Promise.resolve(landed ? { oldestEntryId: "oldest" } : undefined); },
  };
  // ChatWindow's loadOlderPage and its sentinel observer, with this render's values.
  context.loadOlderPage = (sid, before, options) => loadOlderHistoryPage(
    context.requestedCursorRef, before, () => context.loadContext(sid, context.activeLeafId, before, options),
  );
  let observed = null;
  const run = () => {
    const { historyCursor } = context;
    observed = (entries) => onHistorySentinel(entries, {
      loadingOlderRef: context.loadingOlderRef,
      captureScrollAnchor: () => { calls.anchors += 1; },
      requestedCursorRef: context.requestedCursorRef,
      hasEarlierMessages: context.hasEarlierMessages,
      historyCursor,
      sessionId: () => context.session?.id ?? context.sessionIdRef.current,
      loadOlderPage: context.loadOlderPage,
    });
  };
  run();
  return {
    calls,
    context,
    // `reports`: what one callback carries, oldest first.
    reachTop: async (reports = [true]) => {
      observed(reports.map((isIntersecting) => ({ isIntersecting })));
      await new Promise((resolve) => setImmediate(resolve));
    },
    render: (cursor) => {
      context.historyCursor = cursor;
      forgetRequestedCursor(context.requestedCursorRef, cursor);
      run();
    },
  };
}

async function reachTop(state) {
  const { calls, reachTop: report } = mount(state);
  await report();
  return calls;
}

const cursors = (calls) => calls.loads.map((args) => args[2]);

test("only an older page put above the same messages counts as added above", () => {
  const history = (...ids) => ({ messages: ids.map((id) => messages[id]), entryIds: ids });
  const messages = Object.fromEntries(["a", "b", "c", "d", "e"].map((id) => [id, { id }]));
  const shown = history("c", "d");
  assert.equal(messagesAddedAbove(shown, history("a", "b", "c", "d")), 2);
  assert.equal(messagesAddedAbove(shown, shown), 0);
  assert.equal(messagesAddedAbove(shown, history("a", "b", "c", "d", "e")), 0, "a new message below lands at once");
  assert.equal(messagesAddedAbove(shown, history("a", "b", "c", "e")), 0, "another branch");
  assert.equal(messagesAddedAbove(shown, history("a", "b")), 0, "none of them left");
  assert.equal(messagesAddedAbove(shown, { ...history("a", "c", "d"), messages: [messages.a, messages.c, { id: "d" }] }), 0, "read again");
  assert.equal(messagesAddedAbove(history(), history("a", "b")), 0, "the first messages");
});

test("with every message loaded, reaching the top does nothing", async () => {
  assert.deepEqual(await reachTop({ hasEarlierMessages: false }), { loads: [], anchors: 0 });
});

test("with older history on the server, reaching the top fetches the previous page", async () => {
  const { loads, anchors } = await reachTop({ hasEarlierMessages: true });
  assert.equal(anchors, 1);
  assert.deepEqual(loads.map((args) => [...args]), [["a", "leaf", "older", undefined]]);
});

test("a callback with several reports acts on the last, where the sentinel is now", async () => {
  // A page landed and pushed the sentinel out, and the reader went back to the top at once.
  const back = mount({ hasEarlierMessages: true });
  await back.reachTop([false, true]);
  assert.deepEqual(cursors(back.calls), ["older"]);

  const gone = mount({ hasEarlierMessages: true });
  await gone.reachTop([true, false]);
  assert.deepEqual(cursors(gone.calls), []);
});

test("a report before the next cursor renders does not fetch the landed page again", async () => {
  const chat = mount({ hasEarlierMessages: true });
  await chat.reachTop();
  await chat.reachTop();
  assert.deepEqual(cursors(chat.calls), ["older"]);
  assert.equal(chat.calls.anchors, 1);
  chat.render("oldest");
  await chat.reachTop();
  assert.deepEqual(cursors(chat.calls), ["older", "oldest"]);
});

test("a page that did not land, or a cursor a reload brought back, is fetched again", async () => {
  const failed = mount({ hasEarlierMessages: true, landed: false });
  await failed.reachTop();
  await failed.reachTop();
  assert.deepEqual(cursors(failed.calls), ["older", "older"]);

  const reloaded = mount({ hasEarlierMessages: true });
  await reloaded.reachTop();
  reloaded.render("oldest");
  reloaded.render("older");
  await reloaded.reachTop();
  assert.deepEqual(cursors(reloaded.calls), ["older", "older"]);
});
