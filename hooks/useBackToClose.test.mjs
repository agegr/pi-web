import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const React = await jiti.import("react");
const { createRoot } = await jiti.import("react-dom/client");
const { useBackToClose } = await jiti.import("./useBackToClose.ts");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// What createRoot and a commit read of the DOM when the tree renders nothing,
// and a browser whose Back goes to the newest live CloseWatcher.
function fakeBrowser({ coarse = true, supported = true } = {}) {
  const noop = () => {};
  const live = [];
  class CloseWatcher extends EventTarget {
    constructor() { super(); live.push(this); }
    destroy() { const at = live.indexOf(this); if (at >= 0) live.splice(at, 1); }
  }
  const document = { nodeType: 9, activeElement: null, addEventListener: noop, removeEventListener: noop };
  const window = {
    event: undefined, document, HTMLIFrameElement: class {},
    matchMedia: (query) => ({ matches: query === "(pointer: coarse)" && coarse }),
    ...(supported ? { CloseWatcher } : {}),
  };
  document.defaultView = window;
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document, addEventListener: noop, removeEventListener: noop,
  };
  document.documentElement = container;
  globalThis.window = window;
  /** False when the page has nothing to close: the browser navigates. */
  const back = () => {
    const watcher = live.at(-1);
    if (!watcher) return false;
    watcher.destroy();
    watcher.dispatchEvent(new Event("close"));
    return true;
  };
  return { container, live, back };
}

async function mountPanel(browser) {
  const api = {};
  function Panel() {
    const [open, setOpen] = React.useState(false);
    const close = React.useCallback(() => setOpen(false), []);
    useBackToClose(open, close);
    Object.assign(api, { open, setOpen });
    return null;
  }
  const root = createRoot(browser.container);
  await React.act(async () => root.render(React.createElement(Panel)));
  return { api, root };
}

test("Back closes what is open once, then is the browser's again", async () => {
  const browser = fakeBrowser();
  const { api, root } = await mountPanel(browser);
  assert.equal(browser.back(), false, "nothing open");

  for (let round = 0; round < 2; round += 1) {
    await React.act(async () => api.setOpen(true));
    assert.equal(browser.live.length, 1);
    await React.act(async () => assert.equal(browser.back(), true));
    assert.equal(api.open, false);
    assert.equal(browser.back(), false);
  }
  await React.act(async () => root.unmount());
});

test("closing another way, or unmounting, gives Back up", async () => {
  const browser = fakeBrowser();
  const { api, root } = await mountPanel(browser);
  await React.act(async () => api.setOpen(true));
  await React.act(async () => api.setOpen(false));
  assert.equal(browser.back(), false);

  await React.act(async () => api.setOpen(true));
  await React.act(async () => root.unmount());
  assert.equal(browser.back(), false);
});

test("what opened last closes first, whatever rendered in between", async () => {
  const browser = fakeBrowser();
  const closed = [];
  let api;
  function Drawer() {
    const [state, setState] = React.useState({ drawer: false, sheet: false, renders: 0 });
    api = { state, set: (change) => setState((now) => ({ ...now, ...change })) };
    // New functions on every render, as inline handlers are.
    useBackToClose(state.drawer, () => { closed.push(`drawer ${state.renders}`); api.set({ drawer: false }); });
    useBackToClose(state.sheet, () => { closed.push(`sheet ${state.renders}`); api.set({ sheet: false }); });
    return null;
  }
  const root = createRoot(browser.container);
  await React.act(async () => root.render(React.createElement(Drawer)));
  await React.act(async () => api.set({ drawer: true }));
  await React.act(async () => api.set({ sheet: true }));
  await React.act(async () => api.set({ renders: 1 }));
  await React.act(async () => browser.back());
  assert.deepEqual(closed, ["sheet 1"]);
  await React.act(async () => browser.back());
  assert.deepEqual(closed, ["sheet 1", "drawer 1"]);
  assert.equal(browser.back(), false);
  await React.act(async () => root.unmount());
});

test("what a Back leaves open takes the next one too", async () => {
  const browser = fakeBrowser();
  const answers = ["keep", "keep", "discard"];
  let open;
  function Settings() {
    const [shown, setShown] = React.useState(true);
    open = shown;
    useBackToClose(shown, () => { if (answers.shift() === "discard") setShown(false); });
    return null;
  }
  const root = createRoot(browser.container);
  await React.act(async () => root.render(React.createElement(Settings)));
  for (const stays of [true, true, false]) {
    await React.act(async () => assert.equal(browser.back(), true));
    assert.equal(open, stays);
  }
  assert.equal(browser.back(), false);
  await React.act(async () => root.unmount());
});

test("a mouse-driven window and a browser without CloseWatcher are left alone", async () => {
  for (const options of [{ coarse: false }, { supported: false }]) {
    const browser = fakeBrowser(options);
    const { api, root } = await mountPanel(browser);
    await React.act(async () => api.setOpen(true));
    assert.equal(browser.back(), false);
    assert.equal(api.open, true);
    await React.act(async () => root.unmount());
  }
});
