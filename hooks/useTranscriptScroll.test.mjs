import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useTranscriptScroll } = await jiti.import("./useTranscriptScroll.ts");

/** A chat at its tail while a reply streams: 4,000 px of transcript in a 600 px view. */
function streamingChat(t) {
  const frames = [];
  const globals = { requestAnimationFrame: (run) => frames.push(run), cancelAnimationFrame: (id) => { frames[id - 1] = null; } };
  const saved = Object.fromEntries(Object.keys(globals).map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, globals);
  t.after(() => Object.assign(globalThis, saved));

  let onScroll = () => {};
  const container = {
    scrollTop: 3400,
    scrollHeight: 4000,
    clientHeight: 600,
    /** Where a smooth scroll is on its way to; any other scroll ends it, as in a browser. */
    smoothTo: null,
    addEventListener: (_, listener) => { onScroll = listener; },
    removeEventListener() {},
    scrollTo({ top, behavior }) {
      const target = Math.min(top, this.scrollHeight - this.clientHeight);
      this.smoothTo = behavior === "smooth" ? target : null;
      if (behavior !== "smooth") this.scrollTop = target;
    },
  };
  const props = { messageCount: 0, loading: false, agentRunning: true, agentRunningRef: { current: true }, deferInitialScroll: true };
  const hook = renderHook((next) => useTranscriptScroll(next), props);
  hook.result.scrollContainerRef.current = container;
  hook.rerender({ ...props, messageCount: 2 });
  t.after(() => hook.unmount());
  return {
    container,
    scroll: hook.result,
    /** One frame: the scroll moves to `top`, more of the reply arrives, and what waited for the frame runs. */
    frame(top) {
      if (top !== undefined) { container.scrollTop = top; onScroll(); }
      hook.result.followLiveOutput();
      for (const run of frames.splice(0)) run?.();
    },
  };
}

test("a jump up while a reply streams is not taken back to the tail", (t) => {
  const { container, scroll, frame } = streamingChat(t);
  frame();
  scroll.jumpTo(700, "smooth");
  // The event of a scroll before the jump comes late, and the first frame of the smooth scroll
  // moves a few pixels only.
  frame(3400);
  frame(3393);
  // Nine pixels up, and still at the tail of a transcript that got one shorter.
  container.scrollHeight = 3999;
  frame(3391);
  frame(3300);
  assert.equal(container.smoothTo, 700);
  assert.equal(scroll.isReadingHistory(), true);
});

test("a reader who stops a jump as it starts and scrolls down follows the reply", (t) => {
  const { container, scroll, frame } = streamingChat(t);
  scroll.jumpTo(700, "smooth");
  frame(3396);
  container.scrollHeight = 4040;
  frame(3440);
  assert.equal(scroll.isReadingHistory(), false);
});

test("a jump to the tail follows the reply", (t) => {
  const { container, scroll, frame } = streamingChat(t);
  frame(2000);
  assert.equal(scroll.isReadingHistory(), true);
  scroll.jumpTo(3700, "instant");
  container.scrollHeight = 4100;
  frame();
  assert.equal(scroll.isReadingHistory(), false);
  assert.equal(container.scrollTop, 3500);
});

/** A finished chat opened at its tail; `shrink` is the composer taking a line, or the Agents strip coming in. */
function openedChat(t) {
  const observers = new Set();
  const saved = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe() { observers.add(this); }
    disconnect() { observers.delete(this); }
  };
  t.after(() => { globalThis.ResizeObserver = saved; });
  const container = {
    scrollTop: 0,
    scrollHeight: 4000,
    clientHeight: 600,
    addEventListener() {},
    removeEventListener() {},
    scrollTo({ top }) { this.scrollTop = Math.min(top, this.scrollHeight - this.clientHeight); },
  };
  const props = { messageCount: 0, loading: false, agentRunning: false, agentRunningRef: { current: false }, deferInitialScroll: false };
  const hook = renderHook((next) => useTranscriptScroll(next), props);
  hook.result.scrollContainerRef.current = container;
  hook.rerender({ ...props, messageCount: 2 });
  t.after(() => hook.unmount());
  return {
    container,
    shrink(by) {
      container.clientHeight -= by;
      assert.equal(observers.size, 1);
      for (const observer of observers) observer.callback();
    },
  };
}

test("a view that gets shorter keeps a reader at the tail there", (t) => {
  const { container, shrink } = openedChat(t);
  assert.equal(container.scrollTop, 3400);
  shrink(20);
  shrink(20);
  assert.equal(container.scrollTop, 3440);
});

test("a view that gets shorter leaves the reader of a card opened at the tail", (t) => {
  const { container, shrink } = openedChat(t);
  // The card opens below the reader: nothing scrolls, so no scroll event says the tail is gone.
  container.scrollHeight = 4500;
  shrink(20);
  shrink(20);
  assert.equal(container.scrollTop, 3400);
});
