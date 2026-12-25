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

test("the keyboard sizes the shell; only an unzoomed page is put back", () => {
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
    assert.equal(window.scrollY, 0, "a shifted unzoomed page is put back, as before this change");
    assert.deepEqual(scrolls, [[0, 0]]);
    assert.equal(root.dataset.zoomed, undefined, "100% keeps the root scroll lock");

    viewport.height = 510;
    viewport.emit("resize");
    flush(frames);
    assert.equal(properties.get("--app-viewport-height"), "510px");
    assert.equal(root.dataset.keyboardOpen, "true");
    assert.equal(root.dataset.zoomed, undefined, "an open keyboard is not a zoom");
    assert.deepEqual(scrolls, [[0, 0]], "sizing the shell does not move the page");

    // WebKit can leave the page shifted after the keyboard animation; the
    // settle chain's re-read puts an unzoomed shift back.
    window.scrollY = 120;
    flush(timers);
    assert.equal(window.scrollY, 0, "the settle re-reads put an unzoomed shift back");
    const resetsAtFullSize = scrolls.length;

    viewport.scale = 2;
    viewport.height = 300;
    window.scrollY = 120;
    viewport.emit("resize");
    flush(frames);
    flush(timers);
    assert.equal(root.dataset.zoomed, "true", "a zoomed page releases the root lock");
    assert.equal(root.dataset.keyboardOpen, "true", "keyboard can remain open while zoomed");
    assert.equal(window.scrollY, 120, "a zoomed page is the browser's to pan");
    assert.equal(scrolls.length, resetsAtFullSize, "a zoomed page is never reset");

    viewport.scale = 1;
    viewport.height = 844;
    viewport.emit("resize");
    flush(frames);
    assert.equal(root.dataset.zoomed, undefined, "100% takes the root lock back");
    assert.equal(window.scrollY, 0, "and puts the page back");
    assert.equal(scrolls.length, resetsAtFullSize + 1);

    viewport.scale = 2;
    viewport.emit("resize");
    flush(frames);
    assert.equal(root.dataset.zoomed, "true");
  } finally {
    hook.unmount();
    assert.equal(root.dataset.zoomed, undefined, "unmount leaves no release behind");
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

test("a window hanging over the taskbar caps the shell, and the keyboard never grows it", () => {
  const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement };
  class Element { constructor(tagName) { this.tagName = tagName; this.isContentEditable = false; } }
  globalThis.HTMLElement = Element;
  const frames = new Map();
  let nextId = 0;
  const viewport = emitter({ height: 972, scale: 1 });
  const properties = new Map();
  const root = { dataset: {}, style: {
    setProperty: (key, value) => properties.set(key, value),
    removeProperty: (key) => properties.delete(key),
  } };
  const document = emitter({ documentElement: root, activeElement: new Element("TEXTAREA") });
  const window = emitter({
    visualViewport: viewport, innerHeight: 972, outerHeight: 1072, outerWidth: 1912,
    screenX: 4, screenY: 4, scrollX: 0, scrollY: 0,
    // The taskbar covers the bottom 48px of the screen; the window's bottom is
    // 4px above the screen's bottom, so 44px of the shell sit behind it (#2277).
    screen: { availTop: 0, availLeft: 0, availHeight: 1032, availWidth: 1920 },
    requestAnimationFrame: (fn) => { const id = ++nextId; frames.set(id, fn); return id; },
    cancelAnimationFrame: (id) => frames.delete(id),
    setTimeout: (fn) => { const id = ++nextId; frames.set(id, fn); return id; },
    clearTimeout: (id) => frames.delete(id),
    scrollTo: () => {},
  });
  globalThis.window = window;
  globalThis.document = document;
  const flush = () => {
    while (frames.size) {
      const [id, fn] = frames.entries().next().value;
      frames.delete(id);
      fn();
    }
  };
  const hook = renderHook(useViewportHeight);
  try {
    flush();
    assert.equal(properties.get("--app-viewport-height"), "928px", "the shell ends at the taskbar's edge");
    assert.equal(root.dataset.keyboardOpen, undefined);

    viewport.height = 500;
    viewport.emit("resize");
    flush();
    assert.equal(properties.get("--app-viewport-height"), "500px", "the keyboard's height is smaller than the cap");
    assert.equal(root.dataset.keyboardOpen, "true");

    viewport.height = 972;
    viewport.emit("resize");
    flush();
    assert.equal(properties.get("--app-viewport-height"), "928px", "the cap returns once the keyboard is gone");
    assert.equal(root.dataset.keyboardOpen, undefined);

    // A window the work area holds keeps its own height: nothing is set.
    window.outerHeight = 1000;
    window.screenY = 20;
    window.innerHeight = 928;
    viewport.height = 928;
    viewport.emit("resize");
    flush();
    assert.equal(properties.has("--app-viewport-height"), false);
  } finally {
    hook.unmount();
    assert.equal(properties.has("--app-viewport-height"), false, "unmount leaves no height behind");
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});
