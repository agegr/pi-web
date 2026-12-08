import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// The sidebar drops the unread markers a read covers. React may apply that
// update again over an older state while a lower-priority update to the
// markers waits (the page's first commit runs at Idle priority), which yields
// a new Map on every render; the effect once listed the markers among its
// dependencies, answered each with another update, and never stopped (2026-12-09).
// Real react-dom renders here: the queue's rebase is what has to be exercised.

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const React = await jiti.import("react");
const { createRoot } = await jiti.import("react-dom/client");
const { useDropReadMarks } = await jiti.import("./useDropReadMarks.ts");

// What createRoot and a commit read of the DOM when the tree renders nothing.
function fakeContainer() {
  const noop = () => {};
  const document = { nodeType: 9, activeElement: null, addEventListener: noop, removeEventListener: noop };
  const window = { event: undefined, document, HTMLIFrameElement: class {} };
  document.defaultView = window;
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document, addEventListener: noop, removeEventListener: noop,
  };
  document.documentElement = container;
  globalThis.window = window;
  return container;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const MAX_RENDERS = 200;

test("a read drops a covered marker once, while a lower-priority marker update waits", async () => {
  let renders = 0;
  let api;
  function Sidebar() {
    if (++renders > MAX_RENDERS) throw new Error("the markers never settle");
    const [marks, setMarks] = React.useState(() => new Map([["read", 100], ["kept", 300]]));
    const [readAt, setReadAt] = React.useState(undefined);
    useDropReadMarks(setMarks, readAt);
    api = { marks, setMarks, setReadAt };
    return null;
  }
  const root = createRoot(fakeContainer());
  await React.act(async () => root.render(React.createElement(Sidebar)));
  const mounted = renders;

  await React.act(async () => {
    // Queued below the read's own update: every render until it is applied
    // replays the read's removal over the markers from before it.
    React.startTransition(() => api.setMarks((prev) => new Map(prev).set("finished", 250)));
    api.setReadAt({ read: 200, finished: 260 });
  });

  assert.deepEqual([...api.marks], [["kept", 300]]);
  assert.ok(renders - mounted < 10, `${renders - mounted} renders`);
  await React.act(async () => root.unmount());
});

test("a marker that comes in already covered waits for the next read", async () => {
  let api;
  function Sidebar() {
    const [marks, setMarks] = React.useState(() => new Map());
    const [readAt, setReadAt] = React.useState({ old: 500 });
    useDropReadMarks(setMarks, readAt);
    api = { marks, setMarks, setReadAt };
    return null;
  }
  const root = createRoot(fakeContainer());
  await React.act(async () => root.render(React.createElement(Sidebar)));
  await React.act(async () => api.setMarks(new Map([["old", 400]])));
  assert.deepEqual([...api.marks], [["old", 400]]);
  await React.act(async () => api.setReadAt({ old: 500, other: 600 }));
  assert.deepEqual([...api.marks], []);
  await React.act(async () => root.unmount());
});
