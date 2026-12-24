import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// A page left open past its sign-in: the sidebar's running poll is what finds
// out, and the page goes to the login page, which brings it back. Only Pi Web's
// own 401 says so: a proxy in front of it may answer 401 as well.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useSessionCatalog } = await jiti.import("./useSessionCatalog.ts");

const settle = async () => { for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve)); };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function setUp(t, runningAnswer) {
  const replaced = [];
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const location = { pathname: "/", search: "?session=abc", replace: (url) => replaced.push(url) };
  const saved = { fetch: globalThis.fetch, document: globalThis.document, window: globalThis.window };
  globalThis.document = document;
  globalThis.window = Object.assign(new EventTarget(), { location });
  globalThis.fetch = async (url) => (String(url).startsWith("/api/agent/running")
    ? runningAnswer()
    : json({ sessions: [], version: 1 }));
  let hook;
  t.after(() => {
    hook?.unmount();
    Object.assign(globalThis, saved);
  });
  hook = renderHook(() => useSessionCatalog({ refreshKey: 0, noteUiRevision: () => {} }));
  const poll = async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
  };
  return { replaced, poll };
}

test("Pi Web's own 401 sends the page to the login page once, coming back to it", async (t) => {
  const { replaced, poll } = setUp(t, () => json({ error: "Authentication required", code: "signed_out" }, 401));
  await settle();
  assert.deepEqual(replaced, ["/login?next=%2F%3Fsession%3Dabc"]);
  // A person who stayed (unsaved file edits) is not asked again by every poll.
  await poll();
  await poll();
  assert.equal(replaced.length, 1);
});

test("a 401 from something in front of Pi Web leaves the page where it is", async (t) => {
  const { replaced, poll } = setUp(t, () => new Response("Unauthorized", { status: 401 }));
  await settle();
  await poll();
  assert.deepEqual(replaced, []);
});
