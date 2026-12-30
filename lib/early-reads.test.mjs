import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { EARLY_READS_SCRIPT } = await jiti.import("./early-reads-script.ts");
const { fetchWithEarlyRead, SESSION_UI_STATE_URL } = await jiti.import("./early-reads.ts");
const { sessionViewReadUrl } = await jiti.import("./session-view-prefetch.ts");
const { getInitialNavigation, withTabOpen } = await jiti.import("./initial-navigation.ts");
const { getTabOpen, TAB_OPEN_STORAGE_KEY } = await jiti.import("./tab-session.ts");

/** Runs the document's script at an address, in a tab that remembers `tab`. */
function open(search, tab) {
  const asked = [];
  const window = {};
  const sessionStorage = { getItem: (key) => (key === TAB_OPEN_STORAGE_KEY ? tab ?? null : null) };
  const fetch = (url) => { asked.push(url); return Promise.resolve(new Response(url)); };
  vm.runInNewContext(EARLY_READS_SCRIPT, { window, location: { search }, sessionStorage, fetch, URLSearchParams, Date });
  return { asked, window, sessionStorage };
}

test("the document asks for the session the page is going to open", () => {
  const session = "0b1c-é/1";
  const tabs = [undefined, JSON.stringify({ kind: "session", sessionId: session }), JSON.stringify({ kind: "new", cwd: "/p" }), "{broken", "bare-id"];
  for (const search of ["", "?session=s1", `?session=${encodeURIComponent(session)}&sidebar=collapsed`, "?cwd=%2Fp&session=s1", "?cwd=+&session=s1", "?session="]) {
    for (const tab of tabs) {
      const { asked, sessionStorage } = open(search, tab);
      const { sessionId } = withTabOpen(getInitialNavigation(new URLSearchParams(search)), getTabOpen(sessionStorage));
      // A bare id, as older builds stored it, is left to the page.
      assert.deepEqual(asked, [...(sessionId && sessionId !== "bare-id" ? [sessionViewReadUrl(sessionId, true)] : []), SESSION_UI_STATE_URL], `${search} ${tab}`);
    }
  }
});

test("a page whose storage is blocked still gets its other answers", () => {
  const asked = [];
  vm.runInNewContext(EARLY_READS_SCRIPT, {
    window: {}, location: { search: "" }, URLSearchParams, Date,
    get sessionStorage() { throw new Error("blocked"); },
    fetch: (url) => { asked.push(url); return Promise.resolve(new Response()); },
  });
  assert.deepEqual(asked, [SESSION_UI_STATE_URL]);
});

test("an answer is taken once, and asked for again when it failed or is old", async (t) => {
  const original = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(url); return new Response("asked again"); };
  t.after(() => { globalThis.fetch = original; delete globalThis.window; });
  const body = async (url) => (await fetchWithEarlyRead(url)).text();

  globalThis.window = { __piWebEarlyReads: { at: Date.now(), answers: { "/a": Promise.resolve(new Response("early")), "/b": Promise.reject(new TypeError("Failed to fetch")) } } };
  assert.equal(await body("/a"), "early");
  assert.equal(await body("/a"), "asked again");
  assert.equal(await body("/b"), "asked again");
  assert.deepEqual(asked, ["/a", "/b"]);

  globalThis.window = { __piWebEarlyReads: { at: Date.now() - 60_000, answers: { "/a": Promise.resolve(new Response("early")) } } };
  assert.equal(await body("/a"), "asked again");
  delete globalThis.window;
  assert.equal(await body("/a"), "asked again", "on the server");
});
