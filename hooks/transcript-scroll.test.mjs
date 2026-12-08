import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// useTranscriptScroll against a stand-in scroll container: the first jump to the newest
// message, the sent prompt anchored at the top, the turn's question put at the top when a run
// ends or a session opens, and the live follow that stops once the reader scrolls up. The
// browser check of the real transcript compared these with main.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useTranscriptScroll } = await jiti.import("./useTranscriptScroll.ts");

function fakeContainer({ scrollHeight = 5000, clientHeight = 800 } = {}) {
  const listeners = new Set();
  const container = {
    scrollHeight,
    clientHeight,
    scrollTop: 0,
    calls: [],
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTo({ top, behavior }) {
      container.calls.push({ top, behavior });
      // A smooth scroll starts later, in steps (the test sends them as scroll events).
      if (behavior === "smooth") return;
      container.scrollTop = Math.max(0, Math.min(top, container.scrollHeight - container.clientHeight));
    },
    addEventListener(type, listener) { if (type === "scroll") listeners.add(listener); },
    removeEventListener(type, listener) { if (type === "scroll") listeners.delete(listener); },
    userScrollTo(top) { container.scrollTop = top; for (const listener of listeners) listener(); },
  };
  return container;
}

function setup(t, { deferInitialScroll = false, openOnQuestion = false } = {}) {
  const frames = [];
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  globalThis.cancelAnimationFrame = (id) => { frames[id - 1] = null; };
  t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame; });
  const agentRunningRef = { current: false };
  const props = { messageCount: 0, loading: true, agentRunning: false, agentRunningRef, deferInitialScroll, openOnQuestion };
  const hook = renderHook(useTranscriptScroll, props);
  const container = fakeContainer();
  hook.result.scrollContainerRef.current = container;
  const render = (next) => { Object.assign(props, next); hook.rerender({ ...props }); };
  const runFrames = () => { for (const frame of frames.splice(0)) frame?.(); };
  return { hook, container, render, runFrames, agentRunningRef };
}

test("the first messages open at the newest one, unless a saved position is restored", (t) => {
  const opened = setup(t);
  opened.render({ loading: false, messageCount: 20 });
  assert.deepEqual(opened.container.calls, [{ top: 5000, behavior: "instant" }]);

  // No jump of its own: ChatWindow restores the saved message (scrollToMessage) after it.
  const restored = setup(t, { deferInitialScroll: true });
  restored.render({ loading: false, messageCount: 20 });
  assert.deepEqual(restored.container.calls.filter((call) => call.behavior === "instant"), []);
});

test("a sent prompt is scrolled to the top and held there while its run lasts", (t) => {
  const { hook, container, render, agentRunningRef } = setup(t);
  render({ loading: false, messageCount: 20 });
  container.calls.length = 0;
  // At the tail (scrollTop 4200), the new prompt's row is 1000 px above the view's top.
  hook.result.lastUserMsgRef.current = { getBoundingClientRect: () => ({ top: -1000 }) };

  agentRunningRef.current = true;
  hook.result.anchorPrompt();
  render({ messageCount: 21, agentRunning: true });
  assert.equal(hook.result.promptAnchorActive, true);
  // Its top (4200 - 1000) less 16 px.
  assert.deepEqual(container.calls, [{ top: 3184, behavior: "auto" }]);

  agentRunningRef.current = false;
  render({ agentRunning: false });
  assert.equal(hook.result.promptAnchorActive, false);
});

test("streamed output is followed at the tail, and no longer once the reader scrolls up", (t) => {
  const { hook, container, render, runFrames, agentRunningRef } = setup(t);
  render({ loading: false, messageCount: 20 });
  agentRunningRef.current = true;
  render({ agentRunning: true });
  container.calls.length = 0;

  container.scrollHeight = 5600;
  hook.result.followLiveOutput();
  runFrames();
  assert.deepEqual(container.calls, [{ top: 5600, behavior: "auto" }]);

  container.userScrollTo(1000);
  hook.flush();
  assert.equal(hook.result.showScrollToBottom, true);
  container.calls.length = 0;
  container.scrollHeight = 6000;
  hook.result.followLiveOutput();
  runFrames();
  assert.deepEqual(container.calls, []);
});

test("\"scroll to latest\" mid-run follows the reply, though it grew while the scroll ran", (t) => {
  const { hook, container, render, runFrames, agentRunningRef } = setup(t);
  render({ loading: false, messageCount: 20 });
  agentRunningRef.current = true;
  render({ agentRunning: true });
  // The reader scrolled up: the follow lets go.
  container.userScrollTo(1000);
  hook.flush();
  container.calls.length = 0;

  hook.result.scrollToLatest();
  assert.deepEqual(container.calls, [{ top: 5000, behavior: "smooth" }]);
  // The smooth scroll's steps arrive as scroll events, while the reply grows by more than
  // the reattach tolerance: it ends where the bottom was, short of the new one.
  container.scrollHeight = 6200;
  for (const top of [2500, 3700, 4200]) container.userScrollTo(top);
  hook.flush();
  container.calls.length = 0;

  hook.result.followLiveOutput();
  runFrames();
  assert.deepEqual(container.calls, [{ top: 6200, behavior: "auto" }]);
});

test("a session opened on its question puts it at the top, not the tail", (t) => {
  const { hook, container, render } = setup(t, { openOnQuestion: true });
  // The view starts at 4200, the question's row 200 px above it.
  container.scrollTop = 4200;
  const question = { top: -200 };
  hook.result.lastUserMsgRef.current = { getBoundingClientRect: () => question };
  render({ loading: false, messageCount: 20 });
  // Its top (4200 - 200) less 16 px.
  assert.deepEqual(container.calls, [{ top: 3984, behavior: "auto" }]);

  // The read after the mount drops rows above it (200 px): the next commit puts it back.
  container.calls.length = 0;
  question.top = -400;
  render({ messageCount: 21 });
  assert.deepEqual(container.calls, [{ top: 3568, behavior: "auto" }]);

  // Then the place is the reader's: no scroll of its own.
  container.calls.length = 0;
  render({ messageCount: 22 });
  assert.deepEqual(container.calls, []);

  // Its question is not on the first page: the transcript opens at the tail, as before.
  const elsewhere = setup(t, { openOnQuestion: true });
  elsewhere.render({ loading: false, messageCount: 20 });
  assert.deepEqual(elsewhere.container.calls, [{ top: 5000, behavior: "instant" }]);
});

test("a finished turn is read from its question, after the read that follows it", (t) => {
  const { hook, container, render, agentRunningRef } = setup(t);
  render({ loading: false, messageCount: 20 });
  const question = { top: -1000 };
  hook.result.lastUserMsgRef.current = { getBoundingClientRect: () => question };
  agentRunningRef.current = true;
  render({ agentRunning: true });
  container.calls.length = 0;

  // The reader followed the run to its end: the turn folds.
  hook.result.showTurnQuestion();
  agentRunningRef.current = false;
  render({ agentRunning: false });
  // Its top (4200 - 1000) less 16 px.
  assert.deepEqual(container.calls, [{ top: 3184, behavior: "auto" }]);

  // The read after the run drops rows above the question: it is put back in place.
  container.calls.length = 0;
  question.top = -600;
  render({ messageCount: 21 });
  assert.deepEqual(container.calls, [{ top: 2568, behavior: "auto" }]);

  // Both shots are spent: a later message leaves the reader at the question.
  container.calls.length = 0;
  render({ messageCount: 22 });
  assert.deepEqual(container.calls, []);
});

test("a reader who scrolled away from the run keeps their place", (t) => {
  const { hook, container, render, agentRunningRef } = setup(t);
  render({ loading: false, messageCount: 20 });
  hook.result.lastUserMsgRef.current = { getBoundingClientRect: () => ({ top: -1000 }) };
  agentRunningRef.current = true;
  render({ agentRunning: true });
  container.userScrollTo(1000);
  hook.flush();
  container.calls.length = 0;

  hook.result.showTurnQuestion();
  agentRunningRef.current = false;
  render({ agentRunning: false, messageCount: 21 });
  assert.deepEqual(container.calls, []);
});
