import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useViewportHeight } = await jiti.import("./useViewportHeight.ts");

function emitter(extra = {}) {
  const listeners = new Map();
  return {
    ...extra,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    emit(type) { for (const fn of listeners.get(type) ?? []) fn(); },
  };
}

test("the keyboard changes the shell height, never the page's scroll position", () => {
  const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, getComputedStyle: globalThis.getComputedStyle };
  class Element { constructor(tagName) { this.tagName = tagName; this.isContentEditable = false; } }
  globalThis.HTMLElement = Element;
  const frames = new Map();
  const timers = new Map();
  let nextId = 0;
  const viewport = emitter({ height: 844, scale: 1 });
  const properties = new Map();
  const root = { dataset: {}, style: {
    setProperty: (key, value) => properties.set(key, value),
    removeProperty: (key) => properties.delete(key),
  } };
  const document = emitter({ documentElement: root, activeElement: new Element("TEXTAREA") });
  const scrolls = [];
  const window = emitter({
    visualViewport: viewport, innerHeight: 844, scrollX: 0, scrollY: 150,
    requestAnimationFrame: (fn) => { const id = ++nextId; frames.set(id, fn); return id; },
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (fn) => { const id = ++nextId; timers.set(id, fn); return id; },
    clearTimeout: (id) => timers.delete(id),
    scrollTo: (x, y) => { scrolls.push([x, y]); window.scrollX = x; window.scrollY = y; },
  });
  globalThis.window = window;
  globalThis.document = document;
  const flush = (queue) => {
    while (queue.size) {
      const [id, fn] = queue.entries().next().value;
      queue.delete(id);
      fn();
    }
  };
  const hook = renderHook(useViewportHeight);
  try {
    flush(frames);
    flush(timers);
    assert.equal(window.scrollY, 150, "mount and settle reads must not reset normal scrolling");
    assert.deepEqual(scrolls, []);

    viewport.height = 510;
    viewport.emit("resize");
    flush(frames);
    assert.equal(properties.get("--app-viewport-height"), "510px");
    assert.equal(root.dataset.keyboardOpen, "true");
    assert.deepEqual(scrolls, [], "opening the keyboard must not reset the page");

    viewport.height = 844;
    window.scrollY = 120;
    viewport.emit("resize");
    flush(frames);
    flush(timers);
    assert.equal(window.scrollY, 120, "closing the keyboard must not reset later scrolling");
    assert.equal(properties.has("--app-viewport-height"), false);
    assert.equal(root.dataset.keyboardOpen, undefined);
    assert.deepEqual(scrolls, []);

    viewport.scale = 2;
    viewport.height = 300;
    viewport.emit("resize");
    flush(frames);
    flush(timers);
    assert.equal(root.dataset.keyboardOpen, "true", "keyboard can remain open while zoomed");
    assert.equal(root.dataset.zoomed, "true", "a zoomed pane may chain into the document");
    assert.equal(window.scrollY, 120, "pinch zoom must not be reset");
    assert.deepEqual(scrolls, [], "a zoomed page is the browser's to pan");

    viewport.scale = 1;
    viewport.height = 844;
    viewport.emit("resize");
    flush(frames);
    assert.equal(root.dataset.zoomed, undefined, "100% keeps the panes' overscroll");
  } finally {
    hook.unmount();
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});
