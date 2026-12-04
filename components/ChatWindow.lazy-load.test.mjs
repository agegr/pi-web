import assert from "node:assert/strict";
import test from "node:test";

const { forgetRequestedCursor, loadOlderHistoryPage, onHistorySentinel } = await import("../lib/chat-lazy-load.ts");

// Mounts the observer effect with the given history state; `reachTop()` is the
// sentinel coming into view, `render(cursor)` the next cursor rendering.
function mount({ hasEarlierMessages, landed = true }) {
  const calls = { visibleCount: 50, loads: [] };
  const context = {
    scrollContainerRef: { current: { scrollHeight: 4000, scrollTop: 0 } },
    loadingOlderRef: { current: false }, prevScrollDistanceRef: { current: null }, requestedCursorRef: { current: null },
    hasEarlierMessages, historyCursor: "older", session: { id: "a" }, sessionIdRef: { current: "a" }, activeLeafId: "leaf",
    setVisibleCount: (update) => { calls.visibleCount = update(calls.visibleCount); },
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
      container: context.scrollContainerRef.current,
      loadingOlderRef: context.loadingOlderRef,
      prevScrollDistanceRef: context.prevScrollDistanceRef,
      requestedCursorRef: context.requestedCursorRef,
      hasEarlierMessages: context.hasEarlierMessages,
      historyCursor,
      sessionId: () => context.session?.id ?? context.sessionIdRef.current,
      setVisibleCount: context.setVisibleCount,
      loadOlderPage: context.loadOlderPage,
    });
  };
  run();
  return {
    calls,
    context,
    reachTop: async () => {
      observed([{ isIntersecting: true }]);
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
  const { calls, context, reachTop: report } = mount(state);
  await report();
  return { ...calls, scrollDistance: context.prevScrollDistanceRef.current };
}

const cursors = (calls) => calls.loads.map((args) => args[2]);

test("with every message loaded, reaching the top widens the window over rows still hidden", async () => {
  assert.deepEqual(await reachTop({ hasEarlierMessages: false }), { visibleCount: 100, loads: [], scrollDistance: 4000 });
});

test("with older history on the server, reaching the top fetches the previous page", async () => {
  const { visibleCount, loads } = await reachTop({ hasEarlierMessages: true });
  assert.equal(visibleCount, 50);
  assert.deepEqual(loads.map((args) => [...args]), [["a", "leaf", "older", undefined]]);
});

test("a report before the next cursor renders does not fetch the landed page again", async () => {
  const chat = mount({ hasEarlierMessages: true });
  await chat.reachTop();
  await chat.reachTop();
  assert.deepEqual(cursors(chat.calls), ["older"]);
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
