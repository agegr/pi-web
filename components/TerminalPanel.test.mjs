import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";
import { createTerminalWriter, terminalRequest } from "../lib/terminal-client.ts";
import { orderedTerminalInput, TERMINAL_WRITER_ID } from "../lib/terminal-input-order.ts";

test("terminal errors preserve server diagnostics and explain non-JSON responses", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  for (const body of [null, "<html>Server error</html>", "null"]) {
    fetch.mock.mockImplementation(async () => new Response(body, { status: 500 }));
    await assert.rejects(terminalRequest("/api/terminal"), /HTTP 500.*pi-web server log/);
  }
  fetch.mock.mockImplementation(async () => Response.json({ error: "Native module missing; run npm rebuild node-pty" }, { status: 500 }));
  await assert.rejects(terminalRequest("/api/terminal"), /Native module missing; run npm rebuild node-pty/);
});

/** A server that answers when told to: every request's body, and `answer(i, response)`. */
function heldRequests(t) {
  const sent = [];
  const answers = [];
  t.mock.method(globalThis, "fetch", (_url, options) => {
    sent.push(JSON.parse(options.body));
    return new Promise((resolve, reject) => answers.push({ resolve, reject }));
  });
  return {
    sent,
    answer: async (index, response = Response.json({ success: true })) => { answers[index].resolve(response); await setImmediate(); },
    drop: async (index) => { answers[index].reject(new TypeError("Failed to fetch")); await setImmediate(); },
  };
}

/** `text` typed a key at a time. */
async function type(writer, text) {
  for (const key of text) {
    writer.write(key);
    await setImmediate();
  }
}

const settled = async (promise) => {
  let done = false;
  void promise.then(() => { done = true; });
  await setImmediate();
  return done;
};

test("a key does not wait for the answer to the one before it", async (t) => {
  const { sent, answer } = heldRequests(t);
  const writer = createTerminalWriter("id", assert.fail);
  await type(writer, "abcde");
  // Three requests out; what is typed meanwhile goes together in the next.
  assert.deepEqual(sent.map(({ seq, data }) => [seq, data]), [[1, "a"], [2, "b"], [3, "c"]]);
  await answer(1);
  assert.deepEqual(sent.slice(3).map(({ seq, data }) => [seq, data]), [[4, "de"]]);
  assert.equal(new Set(sent.map(({ writerId }) => writerId)).size, 1);
  assert.match(sent[0].writerId, TERMINAL_WRITER_ID);
  const other = createTerminalWriter("id", assert.fail);
  await type(other, "x");
  assert.equal(sent[4].seq, 1);
  assert.notEqual(sent[4].writerId, sent[0].writerId, "each writer has an order of its own");
});

test("with fewer connections free it sends fewer requests at once, and tries again after a minute", async (t) => {
  const { sent, answer } = heldRequests(t);
  let report;
  let watching = false;
  const original = Object.getOwnPropertyDescriptor(globalThis, "PerformanceObserver");
  t.after(() => Object.defineProperty(globalThis, "PerformanceObserver", original));
  Object.defineProperty(globalThis, "PerformanceObserver", { configurable: true, value: class {
    constructor(callback) { report = (entries) => callback({ getEntries: () => entries }); }
    observe() { watching = true; }
    disconnect() { watching = false; }
  } });
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const request = (waited, fields = {}) => ({ name: "http://host/api/terminal/id", startTime: now, fetchStart: now, connectStart: now, connectEnd: now, requestStart: now + waited, ...fields });
  const writer = createTerminalWriter("id", assert.fail);
  let answers = 0;
  /** How many of five keys go out before the first answer. */
  const atOnce = async () => {
    const before = sent.length;
    await type(writer, "abcde");
    const count = sent.length - before;
    while (answers < sent.length) await answer(answers++);
    return count;
  };
  assert.equal(await atOnce(), 3);
  // A pause closes connections: the keys after it wait for new ones to open, which is no shortage.
  report([request(180), request(180), request(0), request(180), request(180, { connectEnd: now + 180 }), request(180)]);
  report([request(180, { name: "http://host/api/sessions" })]);
  assert.equal(await atOnce(), 3);
  report([request(1), request(180), request(180), request(180)]);
  assert.equal(await atOnce(), 2);
  now += 10;
  report([1, 2, 3].map(() => request(180, { startTime: now - 10 - 1 })));
  assert.equal(await atOnce(), 2, "requests sent before the change do not count");
  report([request(180), request(180), request(180)]);
  assert.equal(await atOnce(), 1);
  report([request(180), request(180), request(180)]);
  assert.equal(await atOnce(), 1);
  now += 60_001;
  assert.equal(await atOnce(), 3);
  assert.equal(watching, true);
  await writer.stop();
  assert.equal(watching, false);
});

test("several writes in one task go in one request", async (t) => {
  const { sent } = heldRequests(t);
  const writer = createTerminalWriter("id", assert.fail);
  for (const answer of ["\x1b[?1;2c", "\x1b[>0;276;0c", "\x1b[1;1R"]) writer.write(answer);
  await setImmediate();
  assert.deepEqual(sent.map(({ data }) => data), ["\x1b[?1;2c\x1b[>0;276;0c\x1b[1;1R"]);
});

test("large Unicode pastes preserve characters while bounding input requests", async (t) => {
  const chunks = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { seq, data } = JSON.parse(options.body);
    chunks.push(data);
    assert.equal(seq, chunks.length);
    return Response.json({ success: true });
  });
  const writer = createTerminalWriter("id", assert.fail);
  const text = "a".repeat(32767) + "\u{1f600}".repeat(40000);
  writer.write(text);
  await setImmediate();
  assert.equal(chunks.join(""), text);
  assert.ok(chunks.every((chunk) => chunk.length <= 65536 && chunk.isWellFormed()));
  await writer.stop();
});

test("requests that overtake each other are typed in the order of the keys", async (t) => {
  const writers = new Map();
  let typed = "";
  let overtaken = 0;
  let last = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { writerId, seq, data } = JSON.parse(options.body);
    await delay([12, 0, 6, 1][seq % 4]);
    if (seq < last) overtaken += 1;
    last = seq;
    assert.equal(await orderedTerminalInput(writers, writerId, seq, data, (input) => { typed += input; }), true);
    return Response.json({ success: true });
  });
  const writer = createTerminalWriter("id", assert.fail);
  const text = "printf '%s' \"the quick brown fox jumps over the lazy dog\"\r";
  for (const key of text) {
    writer.write(key);
    await delay(1);
  }
  for (let tries = 0; typed.length < text.length && tries < 1000; tries += 1) await delay(1);
  assert.equal(typed, text);
  assert.ok(overtaken > 0, "some did arrive early");
  await writer.stop();
});

test("dragging the panel's edge sends the newest size and holds no key up", async (t) => {
  const { sent, answer } = heldRequests(t);
  const writer = createTerminalWriter("id", assert.fail);
  for (let i = 0; i < 20; i += 1) writer.resize(80 + i, 24);
  await type(writer, "x");
  assert.deepEqual(sent.map(({ type, cols, data }) => [type, cols ?? data]), [["resize", 80], ["input", "x"]]);
  await answer(0);
  assert.deepEqual(sent.slice(2), [{ type: "resize", cols: 99, rows: 24 }]);
  await answer(2);
  assert.equal(sent.length, 3);
});

test("a failure ends the writer: one error, nothing queued is sent, nothing is sent again", async (t) => {
  const { sent, answer } = heldRequests(t);
  const errors = [];
  const writer = createTerminalWriter("id", (error) => errors.push(error.message));
  await type(writer, "abcd");
  writer.resize(100, 30);
  writer.resize(101, 30);
  await answer(0, Response.json({ error: "gone" }, { status: 404 }));
  await answer(1, Response.json({ error: "lost" }, { status: 409 }));
  await answer(3);
  await type(writer, "e");
  writer.resize(102, 30);
  assert.deepEqual(errors, ["gone"]);
  assert.deepEqual(sent.map(({ data, cols }) => data ?? cols), ["a", "b", "c", 100]);
});

test("stopping drops what is queued and waits for what was sent, however often it is asked", async (t) => {
  const { sent, answer } = heldRequests(t);
  const writer = createTerminalWriter("id", assert.fail);
  await type(writer, "abcd");
  // Closing the tab waits before it ends the shell, and the panel's cleanup may stop the writer too.
  const [closing, cleanup] = [writer.stop(), writer.stop()];
  await answer(0);
  await answer(1);
  assert.equal(await settled(closing), false);
  await answer(2);
  assert.equal(await settled(closing), true);
  assert.equal(await settled(cleanup), true);
  assert.equal(sent.length, 3);
});

test("closing or restarting after a lost request does not wait for the input held behind it", async (t) => {
  const { drop } = heldRequests(t);
  const errors = [];
  const failed = createTerminalWriter("id", (error) => errors.push(error.message));
  await type(failed, "abc");
  await drop(0);
  assert.deepEqual(errors, ["Failed to fetch"]);
  assert.equal(await settled(failed.stop()), true);
  const stopping = createTerminalWriter("id", assert.fail);
  await type(stopping, "abc");
  const stopped = stopping.stop();
  assert.equal(await settled(stopped), false);
  await drop(3);
  assert.equal(await settled(stopped), true);
});

test("the terminal keeps xterm's screen-reader mode off, which is what lets an IME commit punctuation", () => {
  const source = readFileSync(new URL("./TerminalPanel.tsx", import.meta.url), "utf8");
  // xterm 6 drops an IME's `insertText` while that mode is on (xtermjs/xterm.js#3679), and a
  // Chinese IME commits its punctuation that way instead of through a composition (#5835).
  assert.match(source, /screenReaderMode: false,/);
  assert.doesNotMatch(source, /screenReaderMode: true/);
});

// --- Focus across mount, reload restore, tab activation and stream reconnects ---

registerHooks({
  load(url, context, nextLoad) {
    if (url.includes("node_modules/@xterm/xterm/")) {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          export const instances = [];
          export class Terminal {
            constructor(options) {
              this.options = { ...options };
              this.cols = 80;
              this.rows = 24;
              this.modes = { applicationCursorKeysMode: false };
              this.focusCalls = 0;
              instances.push(this);
            }
            loadAddon() {}
            open(container) {
              this.container = container;
              this.element = { querySelector: () => null };
              this.textarea = container.ownerDocument.createElement("textarea");
            }
            attachCustomKeyEventHandler() {}
            onData() { return { dispose() {} }; }
            onResize() { return { dispose() {} }; }
            write(_data, callback) { callback?.(); }
            reset() {}
            hasSelection() { return false; }
            focus() {
              this.focusCalls += 1;
              this.textarea.ownerDocument.activeElement = this.textarea;
            }
            dispose() {
              this.disposed = true;
              if (this.textarea?.ownerDocument.activeElement === this.textarea) {
                this.textarea.ownerDocument.activeElement = this.textarea.ownerDocument.body;
              }
            }
          }
        `,
      };
    }
    if (url.includes("node_modules/@xterm/addon-fit/")) {
      return {
        format: "module",
        shortCircuit: true,
        source: "export class FitAddon { fit() {} }",
      };
    }
    return nextLoad(url, context);
  },
});

const noop = () => {};
let finePointer = true;
const streams = [];
class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    streams.push(this);
  }
  close() { this.readyState = 2; }
}

class DomNode {
  constructor(tagName, ownerDocument) {
    Object.assign(this, {
      nodeType: 1, nodeName: tagName, tagName, ownerDocument,
      namespaceURI: "http://www.w3.org/1999/xhtml",
      childNodes: [], parentNode: null, attributes: {}, listeners: {},
      dataset: {}, classList: { add: noop, remove: noop, toggle: noop },
      style: { setProperty: noop, removeProperty: noop },
      // Desktop right-panel children keep their fixed width even while closed.
      offsetWidth: 480, offsetHeight: 640,
    });
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  set textContent(_) { this.childNodes = []; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, fn) { (this.listeners[type] ??= new Set()).add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  insertBefore(child, before) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    return child;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  removeChild(child) {
    child.parentNode = null;
    const at = this.childNodes.indexOf(child);
    if (at >= 0) this.childNodes.splice(at, 1);
    return child;
  }
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.childNodes) {
      const hit = child.find?.(predicate);
      if (hit) return hit;
    }
    return null;
  }
}

const panelDocument = {
  nodeType: 9, activeElement: null,
  addEventListener: noop, removeEventListener: noop,
  createElement: (tag) => new DomNode(tag.toUpperCase(), panelDocument),
  createElementNS: (_ns, tag) => new DomNode(tag.toUpperCase(), panelDocument),
  createTextNode: (text) => ({ nodeType: 3, nodeValue: text, parentNode: null }),
  querySelector: () => null,
};
panelDocument.documentElement = panelDocument.createElement("html");
panelDocument.body = panelDocument.createElement("body");
panelDocument.activeElement = panelDocument.body;
const windowListeners = {};
const panelWindow = {
  event: undefined, document: panelDocument, screen: {},
  navigator: { userAgent: "Node", languages: ["en"], onLine: true },
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  HTMLIFrameElement: class {},
  matchMedia: (query) => ({
    matches: query === "(pointer: fine)" ? finePointer : false,
    addEventListener: noop, removeEventListener: noop,
  }),
  addEventListener: (type, fn) => (windowListeners[type] ??= new Set()).add(fn),
  removeEventListener: (type, fn) => windowListeners[type]?.delete(fn),
  dispatch: (type, event = {}) => { for (const fn of windowListeners[type] ?? []) fn(event); },
  setTimeout, clearTimeout,
};
panelDocument.defaultView = panelWindow;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.document = panelDocument;
globalThis.window = panelWindow;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: panelWindow.navigator });
globalThis.EventSource = FakeEventSource;
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { createRoot } = await jiti.import("react-dom/client");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { instances } = await jiti.import("@xterm/xterm");
const { TerminalPanel } = await jiti.import("./TerminalPanel.tsx");

async function mountTerminalPanel(t, { tab, active = true, fine = true }) {
  finePointer = fine;
  instances.length = 0;
  streams.length = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({ id: tab.id, cwd: tab.cwd }));
  const composer = panelDocument.createElement("textarea");
  panelDocument.activeElement = composer;
  const host = panelDocument.createElement("div");
  const root = createRoot(host);
  let current = { tab, active };
  const render = () => React.act(async () => {
    root.render(React.createElement(React.StrictMode, null,
      React.createElement(I18nProvider, null,
        React.createElement(TerminalPanel, {
          tab: current.tab,
          active: current.active,
          onNew: noop, onRestart: noop, onClosed: noop, onCloseError: noop,
        }),
      ),
    ));
  });
  await render();
  t.after(async () => {
    finePointer = true;
    await React.act(async () => { root.unmount(); });
    await setImmediate();
  });
  return {
    composer,
    host,
    terminal: () => instances.at(-1),
    stream: () => streams.at(-1),
    setActive: async (nextActive) => {
      current = { ...current, active: nextActive };
      await render();
    },
    openStream: () => React.act(async () => { streams.at(-1).onopen(); }),
    reconnectStream: async () => {
      const lost = streams.at(-1);
      await React.act(async () => {
        lost.onerror();
        panelWindow.dispatch("online");
      });
      assert.notEqual(streams.at(-1), lost, "a dropped stream opens a fresh EventSource");
      await React.act(async () => { streams.at(-1).onopen(); });
    },
    clickReconnect: async () => {
      const button = host.find((node) => node.tagName === "BUTTON" && node.attributes["aria-label"] === "Reconnect terminal");
      assert.ok(button, "Reconnect terminal button must be rendered");
      const propsKey = Object.keys(button).find((key) => key.startsWith("__reactProps$"));
      await React.act(async () => { button[propsKey].onClick({}); });
    },
  };
}

test("a newly opened terminal focuses immediately and never steals focus when its stream opens or reconnects", async (t) => {
  const panel = await mountTerminalPanel(t, { tab: { id: "new-1", cwd: "/repo", n: 1 }, active: true });
  assert.equal(panelDocument.activeElement, panel.terminal().textarea);
  assert.equal(panel.terminal().focusCalls, 1);

  // If the user moves to the chat composer before or after the stream opens, opening and
  // automatic SSE reconnects leave the composer's focus alone.
  panelDocument.activeElement = panel.composer;
  await panel.openStream();
  assert.equal(panelDocument.activeElement, panel.composer);
  assert.equal(panel.terminal().focusCalls, 1);

  await panel.reconnectStream();
  assert.equal(panelDocument.activeElement, panel.composer);
  assert.equal(panel.terminal().focusCalls, 1);

  // A dropped stream reconnecting while the desktop file panel is closed (active=false,
  // container still sized) must not focus the hidden terminal either.
  await panel.setActive(false);
  await panel.reconnectStream();
  assert.equal(panelDocument.activeElement, panel.composer);
});

test("a terminal restored on page reload leaves focus in the composer until the user switches to it", async (t) => {
  for (const initiallyActive of [true, false]) {
    const panel = await mountTerminalPanel(t, {
      tab: { id: `restored-${initiallyActive}`, cwd: "/repo", n: 1, restored: true },
      active: initiallyActive,
    });
    assert.equal(panelDocument.activeElement, panel.composer);
    assert.equal(panel.terminal().focusCalls, 0);

    await panel.openStream();
    assert.equal(panelDocument.activeElement, panel.composer);
    assert.equal(panel.terminal().focusCalls, 0);

    await panel.reconnectStream();
    assert.equal(panelDocument.activeElement, panel.composer);
    assert.equal(panel.terminal().focusCalls, 0);

    if (initiallyActive) await panel.setActive(false);
    await panel.setActive(true);
    assert.equal(panelDocument.activeElement, panel.terminal().textarea);
    assert.equal(panel.terminal().focusCalls, 1);
  }
});

test("clicking Reconnect focuses the recreated terminal, while coarse pointers never autofocus", async (t) => {
  const panel = await mountTerminalPanel(t, {
    tab: { id: "restored-err", cwd: "/repo", n: 1, restored: true },
    active: true,
  });
  await panel.openStream();
  const first = panel.terminal();
  assert.equal(first.focusCalls, 0);

  await React.act(async () => {
    panel.stream().onmessage({ data: JSON.stringify({ id: "restored-err", type: "missing" }) });
  });
  // Clicking the Reconnect button unmounts the button (dropping focus to body) and recreates xterm.
  panelDocument.activeElement = panelDocument.body;
  await panel.clickReconnect();
  assert.notEqual(panel.terminal(), first);
  assert.equal(panelDocument.activeElement, panel.terminal().textarea);
  assert.equal(panel.terminal().focusCalls, 1);

  panelDocument.activeElement = panel.composer;
  await panel.openStream();
  await panel.reconnectStream();
  assert.equal(panelDocument.activeElement, panel.composer);
  assert.equal(panel.terminal().focusCalls, 1);

  const touch = await mountTerminalPanel(t, {
    tab: { id: "touch-1", cwd: "/repo", n: 1 },
    active: false,
    fine: false,
  });
  assert.equal(panelDocument.activeElement, touch.composer);
  await touch.setActive(true);
  await touch.openStream();
  assert.equal(panelDocument.activeElement, touch.composer);
  assert.equal(touch.terminal().focusCalls, 0);
});
