import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// The page shell reads the toolbar through useChatToolbarSlice(): each message of the shown
// session changes the branch tree, stats and context use, and must not render the shell.
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { createRoot } = await jiti.import("react-dom/client");
const { createChatToolbarFeed } = await jiti.import("@/lib/chat-toolbar-feed");
const { sameChatToolbarShell, selectChatToolbarShell, useChatToolbarSlice, useChatToolbarState } = await jiti.import("./useChatToolbar.ts");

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
  globalThis.document = document;
  return container;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test("a message renders the figures, never the page shell", async (t) => {
  const feed = createChatToolbarFeed();
  const renders = { shell: 0, figures: 0 };
  let shell;
  function Shell() {
    renders.shell += 1;
    shell = useChatToolbarSlice(feed, selectChatToolbarShell, sameChatToolbarShell);
    return null;
  }
  function Figures() {
    renders.figures += 1;
    useChatToolbarState(feed);
    return null;
  }
  const root = createRoot(fakeContainer());
  await React.act(async () => root.render(React.createElement(React.Fragment, null, React.createElement(Shell), React.createElement(Figures))));
  t.after(() => React.act(async () => root.unmount()));

  const node = (id, children = []) => ({ entry: { id }, children });
  const stats = (n) => ({ sessionId: "s", userMessages: n, assistantMessages: n, toolCalls: 0, toolResults: 0, totalMessages: 2 * n, tokens: { input: n, output: n, cacheRead: 0, cacheWrite: 0, total: 2 * n }, cost: 0 });
  // Each message lands in a render of its own, as they arrive over the stream.
  for (let n = 1; n <= 200; n++) {
    await React.act(async () => {
      feed.set({ branchTree: [node("root", [node(`m${n}`)])], branchActiveLeafId: `m${n}`, sessionStats: stats(n), contextUsage: { percent: n / 10, contextWindow: 200000, tokens: n }, hasTurns: true });
    });
  }
  assert.equal(shell.hasUserMessages, true);
  assert.equal(shell.hasBranchTree, true);
  assert.equal(shell.hasBranches, false);
  assert.equal(renders.shell, 2, "once on mount, once when the first message brought a tree and turns");
  assert.equal(renders.figures, 201);
});
