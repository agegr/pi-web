import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// useTranscriptScroll against a stand-in scroll container: the first jump to the newest
// message, the sent prompt anchored at the top, the last question held at the top once a turn
// has ended or a session is opened, and the live follow that stops once the reader scrolls up.
// The browser check of the real transcript compared these with main.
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

test("a session opened on its question holds it at the top, not at the tail", (t) => {
  const { hook, container, render } = setup(t, { openOnQuestion: true });
  // The question's row sits 1000 px above the view's top (the view starts at 4200).
  let questionTop = -1000;
  hook.result.lastUserMsgRef.current = { getBoundingClientRect: () => ({ top: questionTop }) };
  container.scrollTop = 4200;
  render({ loading: false, messageCount: 20 });
  assert.equal(hook.result.questionAtTop, true);
  // Its top (4200 - 1000) less 16 px, and no jump to the tail.
  assert.deepEqual(container.calls, [{ top: 3184, behavior: "auto" }]);

  // Rows appeared above it (200 px): the next commit puts it back at the top.
  questionTop = -800;
  render({});
  assert.deepEqual(container.calls.at(-1), { top: 2368, behavior: "auto" });

  // The reader scrolls: nothing pulls them back.
  container.userScrollTo(2000);
  hook.flush();
  assert.equal(hook.result.questionAtTop, false);
  questionTop = -1500;
  render({});
  assert.equal(container.calls.length, 2);
});

test("a finished turn puts its question at the top, once the run is over", (t) => {
  const { hook, container, render, agentRunningRef } = setup(t);
  render({ loading: false, messageCount: 20 });
  hook.result.lastUserMsgRef.current = { getBoundingClientRect: () => ({ top: -1000 }) };
  agentRunningRef.current = true;
  render({ agentRunning: true });
  container.calls.length = 0;

  // The reader followed the run to its end (scrollTop 4200): the turn ends.
  hook.result.requestQuestionAtTop();
  hook.flush();
  assert.equal(hook.result.questionAtTop, true);
  // Still running: the question waits for the turn's regrouping.
  render({ messageCount: 21 });
  assert.deepEqual(container.calls, []);

  agentRunningRef.current = false;
  render({ agentRunning: false, messageCount: 22 });
  assert.deepEqual(container.calls, [{ top: 3184, behavior: "auto" }]);

  // A run of its own takes the transcript back.
  agentRunningRef.current = true;
  render({ agentRunning: true });
  hook.flush();
  assert.equal(hook.result.questionAtTop, false);
});

test("a reader who scrolled away from the run keeps their place when the turn ends", (t) => {
  const { hook, container, render, agentRunningRef } = setup(t);
  render({ loading: false, messageCount: 20 });
  agentRunningRef.current = true;
  render({ agentRunning: true });
  container.userScrollTo(1000);
  hook.flush();
  container.calls.length = 0;

  hook.result.requestQuestionAtTop();
  hook.flush();
  assert.equal(hook.result.questionAtTop, false);
  agentRunningRef.current = false;
  render({ agentRunning: false, messageCount: 21 });
  assert.deepEqual(container.calls, []);
});
