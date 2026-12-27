import assert from "node:assert/strict";
import test from "node:test";

const missing = () => Promise.reject(Object.assign(new Error("Loading chunk 1059 failed."), { name: "ChunkLoadError" }));
const WAITING = Symbol("waiting");
const settled = (promise) => Promise.race([promise, new Promise((resolve) => setImmediate(resolve, WAITING))]);

// One browser tab: its storage outlives the pages loaded in it, each of which has the module to itself.
let pages = 0;
function openTab(t, { blocked = false } = {}) {
  const stored = new Map();
  const tab = { reloads: 0, serverUp: true };
  const previous = { window: globalThis.window, fetch: globalThis.fetch };
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "http://localhost:30141/?session=s1");
    // A browser refuses to follow a redirect to another origin.
    if (!tab.serverUp || (tab.signInElsewhere && init.redirect !== "manual")) throw new TypeError("Failed to fetch");
    if (tab.signInElsewhere) return { ok: false, type: "opaqueredirect" };
    return new Response(null, { status: tab.status ?? 200 });
  };
  globalThis.window = {
    location: { href: "http://localhost:30141/?session=s1", reload: () => { tab.reloads += 1; } },
    get sessionStorage() {
      if (blocked) throw new DOMException("blocked", "SecurityError");
      return { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
    },
  };
  t.after(() => { Object.assign(globalThis, previous); });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  tab.loadPage = async () => (await import(`./page-part.ts?page=${pages += 1}`)).loadPagePart;
  return tab;
}

test("a part an update replaced loads the page anew instead of failing it", async (t) => {
  const tab = openTab(t);
  const loadPagePart = await tab.loadPage();
  assert.equal(await loadPagePart(async () => "settings"), "settings");
  assert.equal(tab.reloads, 0);
  // Nothing takes the part's place while the browser leaves, so the chat stays on screen.
  assert.equal(await settled(loadPagePart(missing)), WAITING);
  assert.equal(tab.reloads, 1);
  // Another part opened meanwhile (or after unsaved edits kept the page) does not fail it either.
  assert.equal(await settled(loadPagePart(missing)), WAITING);
});

test("while the server does not answer, the part is asked for again and the page stays", async (t) => {
  const tab = openTab(t);
  const loadPagePart = await tab.loadPage();
  let there = false;
  let asked = 0;
  const load = () => { asked += 1; return there ? Promise.resolve("settings") : missing(); };
  tab.serverUp = false;
  const opening = loadPagePart(load);
  assert.equal(await settled(opening), WAITING);
  // A proxy in front of the restarting server answers for it.
  Object.assign(tab, { serverUp: true, status: 502 });
  t.mock.timers.tick(2_000);
  assert.equal(await settled(opening), WAITING);
  assert.equal(asked, 2);
  // Back with the same build: the part opens as if nothing had happened.
  there = true;
  tab.status = 200;
  t.mock.timers.tick(2_000);
  assert.equal(await opening, "settings");
  assert.equal(tab.reloads, 0);

  // Back with a new build: then the page is outdated.
  there = false;
  tab.serverUp = false;
  const outdated = loadPagePart(load);
  await settled(outdated);
  assert.equal(tab.reloads, 0);
  tab.serverUp = true;
  t.mock.timers.tick(2_000);
  assert.equal(await settled(outdated), WAITING);
  assert.equal(tab.reloads, 1);
});

test("a sign-in that ended is an answer too: the reload leads to it", async (t) => {
  const tab = openTab(t);
  tab.signInElsewhere = true;
  assert.equal(await settled((await tab.loadPage())(missing)), WAITING);
  assert.equal(tab.reloads, 1);
});

test("a part that fails once, with the server there, is only asked for again", async (t) => {
  const tab = openTab(t);
  let asked = 0;
  const load = () => { asked += 1; return asked === 1 ? missing() : Promise.resolve("settings"); };
  assert.equal(await (await tab.loadPage())(load), "settings");
  assert.equal(tab.reloads, 0);
});

test("a part the new page misses too fails as before, until a later update", async (t) => {
  const tab = openTab(t);
  await settled((await tab.loadPage())(missing));
  const loadPagePart = await tab.loadPage();
  await assert.rejects(loadPagePart(missing), { name: "ChunkLoadError" });
  assert.equal(tab.reloads, 1);
  t.mock.timers.tick(30_000);
  assert.equal(await settled(loadPagePart(missing)), WAITING);
  assert.equal(tab.reloads, 2);
});

test("only a missing part reloads the page", async (t) => {
  const tab = openTab(t);
  const broken = new TypeError("undefined is not a function");
  await assert.rejects((await tab.loadPage())(() => Promise.reject(broken)), broken);
  assert.equal(tab.reloads, 0);
});

test("without storage a second reload could not be told from a first, so there is none", async (t) => {
  const tab = openTab(t, { blocked: true });
  await assert.rejects((await tab.loadPage())(missing), { name: "ChunkLoadError" });
  assert.equal(tab.reloads, 0);
});
