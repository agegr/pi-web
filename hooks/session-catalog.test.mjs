import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// The first session list: a quick summary, then the details. A new tab picks
// its project from the details when a summary row still carries its file's
// mtime, so with no session to open the details must not wait out the delay
// that lets a selected chat load first.

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const React = await jiti.import("react");
const { createRoot } = await jiti.import("react-dom/client");
const { useSessionCatalog } = await jiti.import("./useSessionCatalog.ts");
const { readListedSessions } = await jiti.import("@/lib/listed-sessions");

// What createRoot and a commit read of the DOM when the tree renders nothing.
function fakeContainer() {
  const noop = () => {};
  const document = { nodeType: 9, activeElement: null, visibilityState: "visible", addEventListener: noop, removeEventListener: noop };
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const row = {
  path: "/s/a.jsonl", id: "a", cwd: "/work/a", created: "2026-12-01T00:00:00.000Z",
  modified: "2026-12-23T10:00:00.000Z", messageCount: 0, firstMessage: "",
};

function serve(t, { details = "ok" } = {}) {
  const asked = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === "/api/sessions?summary=1") return json({ sessions: [{ ...row, detailsPending: true }], sessionListVersion: 1 });
    if (String(url).startsWith("/api/sessions")) {
      if (details === "stuck") return new Promise(() => {});
      return details === "ok"
        ? json({ sessions: [{ ...row, modified: "2026-12-20T10:00:00.000Z", messageCount: 2 }], sessionListVersion: 2 })
        : json({ error: "boom" }, 500);
    }
    return json({ sessionListVersion: 1 });
  };
  t.after(() => { globalThis.fetch = original; });
  return asked;
}

// Stable, as the sidebar's is: a new one each render would restart the running poll.
const noteUiRevision = () => {};

async function mount(t, detailsAtOnce) {
  let catalog;
  function Sidebar() {
    catalog = useSessionCatalog({ refreshKey: undefined, noteUiRevision, detailsAtOnce });
    return null;
  }
  const root = createRoot(fakeContainer());
  await React.act(async () => root.render(React.createElement(Sidebar)));
  // Unmounted also when an assertion fails: the running poll would keep the test alive.
  t.after(() => React.act(async () => root.unmount()));
  return { get catalog() { return catalog; } };
}

test("a stalled list refresh cannot keep a completed session spinning or block the next poll", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let polls = 0;
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url) => {
    if (url === "/api/sessions?summary=1") return Response.json({ sessions: [row], sessionListVersion: 1 });
    if (url === "/api/agent/running") {
      polls++;
      return Response.json({ sessionListVersion: polls, runningSessionIds: polls === 1 ? [row.id] : [] });
    }
    return new Promise(() => {});
  };
  const page = await mount(t, false);
  assert.equal(page.catalog.runningSessionIds.has(row.id), true);
  await React.act(async () => t.mock.timers.tick(2500));
  assert.equal(polls, 2);
  await React.act(async () => t.mock.timers.tick(2500));
  assert.equal(page.catalog.runningSessionIds.has(row.id), false);
  await React.act(async () => t.mock.timers.tick(2500));
  assert.equal(polls, 3);
});

test("with no session to open, the details follow the summary at once", async (t) => {
  const asked = serve(t);
  const page = await mount(t, true);
  await React.act(() => sleep(100));
  assert.ok(asked.includes("/api/sessions?force=1"), asked.join(", "));
  assert.equal(page.catalog.sessionDetailsLoaded, true);
  assert.equal(page.catalog.detailsSettled, true);
  assert.equal(page.catalog.allSessions[0].messageCount, 2);
});

test("with a session to open, the details wait for its chat to start loading", async (t) => {
  const asked = serve(t);
  const page = await mount(t, false);
  await React.act(() => sleep(100));
  assert.ok(!asked.includes("/api/sessions?force=1"), asked.join(", "));
  assert.equal(page.catalog.sessionDetailsLoaded, false);
  await React.act(() => sleep(800));
  assert.equal(page.catalog.sessionDetailsLoaded, true);
});

test("details that fail leave an error, so the summary is used after all", async (t) => {
  serve(t, { details: "fail" });
  const page = await mount(t, true);
  await React.act(() => sleep(100));
  assert.equal(page.catalog.sessionDetailsLoaded, false);
  assert.equal(page.catalog.detailsSettled, true);
  assert.match(page.catalog.error, /HTTP 500/);
});

test("details that never come are waited for no longer than a second", async (t) => {
  serve(t, { details: "stuck" });
  const page = await mount(t, true);
  await React.act(() => sleep(300));
  assert.equal(page.catalog.loading, false);
  assert.equal(page.catalog.detailsSettled, false);
  await React.act(() => sleep(900));
  assert.equal(page.catalog.detailsSettled, true);
  assert.equal(page.catalog.sessionDetailsLoaded, false);
});

test("the composer's # picker reads the sidebar's list, not the server's again", async (t) => {
  const asked = serve(t);
  const page = await mount(t, true);
  await React.act(() => sleep(100));
  const before = asked.length;
  assert.equal(await readListedSessions(), page.catalog.allSessions);
  assert.equal(asked.length, before);
});

test("until the details land, the # picker asks for the whole list itself", async (t) => {
  const asked = serve(t);
  await mount(t, false);
  await React.act(() => sleep(100));
  assert.ok(!asked.includes("/api/sessions"));
  const [listed] = await readListedSessions();
  assert.equal(listed.messageCount, 2);
  assert.ok(asked.includes("/api/sessions"));
});
