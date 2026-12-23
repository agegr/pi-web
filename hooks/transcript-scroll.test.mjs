import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// useTranscriptScroll against a stand-in scroll container: the first jump to the newest
// message, the sent prompt anchored at the top, and the live follow that stops once the
// reader scrolls up. The browser check of the real transcript compared these with main.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useTranscriptScroll } = await jiti.import("./useTranscriptScroll.ts");

// One per setup(): what is observed, and the report of its new size.
let resized;
globalThis.ResizeObserver = class {
  constructor(report) { resized = () => { if (this.target) report(); }; }
  observe(target) { this.target = target; }
  disconnect() { this.target = null; }
};

function fakeContainer({ scrollHeight = 5000, clientHeight = 800 } = {}) {
  const listeners = new Set();
  const presses = new Set();
  const container = {
    scrollHeight,
    clientHeight,
    scrollTop: 0,
    calls: [],
    firstElementChild: {},
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTo({ top, behavior }) {
      container.calls.push({ top, behavior });
      // A smooth scroll starts later, in steps (the test sends them as scroll events).
      if (behavior === "smooth") return;
      container.scrollTop = Math.max(0, Math.min(top, container.scrollHeight - container.clientHeight));
    },
    addEventListener(type, listener) { (type === "scroll" ? listeners : presses).add(listener); },
    removeEventListener(type, listener) { (type === "scroll" ? listeners : presses).delete(listener); },
    press() { for (const listener of presses) listener(); },
    /** Something in the last rows takes its size: the end moves down, and no scroll event says so. */
    grow(height) { container.scrollHeight += height; resized(); },
    userScrollTo(top) { container.scrollTop = top; for (const listener of listeners) listener(); },
  };
  return container;
}

function setup(t, { deferInitialScroll = false } = {}) {
  const frames = [];
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  globalThis.cancelAnimationFrame = (id) => { frames[id - 1] = null; };
  t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame; });
  const agentRunningRef = { current: false };
  const props = { messageCount: 0, loading: true, agentRunning: false, agentRunningRef, deferInitialScroll };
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

test("the view stays at the end as the last rows take their size, until the reader acts in them", (t) => {
  const { hook, container, render } = setup(t);
  const fromEnd = () => container.scrollHeight - container.clientHeight - container.scrollTop;
  render({ loading: false, messageCount: 20 });
  // Two screenshots load, then a diagram is drawn.
  container.grow(300);
  assert.equal(fromEnd(), 0);
  container.grow(420);
  assert.equal(fromEnd(), 0);
  // Scrolled up, the reader is left where they are; back at the end, it follows again.
  container.userScrollTo(1000);
  container.grow(50);
  assert.equal(container.scrollTop, 1000);
  container.userScrollTo(container.scrollHeight - container.clientHeight);
  container.grow(50);
  assert.equal(fromEnd(), 0);
  // A card opened with a press at the end grows below where it was pressed.
  container.press();
  container.grow(600);
  assert.equal(fromEnd(), 600);
  // "Scroll to latest" asks for the end again: a screenshot down there loads as it comes near.
  hook.result.scrollToLatest();
  container.grow(300);
  assert.equal(fromEnd(), 0);
  hook.unmount();
});

test("a jump to a message, a sent prompt and a restored position are not taken back to the end", (t) => {
  const jumped = setup(t);
  jumped.render({ loading: false, messageCount: 20 });
  jumped.hook.result.scrollToMessage({ getBoundingClientRect: () => ({ top: -3000 }) });
  const at = jumped.container.scrollTop;
  jumped.container.grow(300);
  assert.equal(jumped.container.scrollTop, at);

  const sent = setup(t);
  sent.render({ loading: false, messageCount: 20 });
  sent.hook.result.anchorPrompt();
  sent.container.calls.length = 0;
  sent.container.grow(300);
  assert.deepEqual(sent.container.calls, []);

  const restored = setup(t, { deferInitialScroll: true });
  restored.render({ loading: false, messageCount: 20 });
  restored.container.calls.length = 0;
  restored.container.grow(300);
  assert.deepEqual(restored.container.calls, []);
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
