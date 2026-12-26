import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { backNeedsEntries, createBackEntries } = await jiti.import("./back-entries.ts");

const tick = () => new Promise((resolve) => setImmediate(resolve));

// A tab's history: go() lands a task later, as in a browser, and popstate goes
// to the listeners in the order they were added.
function fakeTab(url = "/?session=a") {
  const entries = [{ state: { tree: url }, url }];
  let at = 0;
  const win = new EventTarget();
  const navigation = new EventTarget();
  const changed = (navigationType) =>
    navigation.dispatchEvent(Object.assign(new Event("currententrychange"), { navigationType }));
  Object.defineProperty(navigation, "currentEntry", { get: () => ({ index: at }) });
  win.location = { get href() { return entries[at].url; } };
  win.history = {
    get state() { return entries[at].state; },
    pushState(state, _title, to) {
      entries.splice(at + 1, Infinity, { state, url: to ?? entries[at].url });
      at += 1;
      changed("push");
    },
    replaceState(state, _title, to) {
      entries[at] = { state, url: to ?? entries[at].url };
      changed("replace");
    },
    go(delta) { setImmediate(() => move(delta)); },
  };
  /** False when there is no entry to go to: the browser leaves the page. */
  const move = (delta) => {
    if (!entries[at + delta]) return false;
    at += delta;
    changed("traverse");
    win.dispatchEvent(new Event("popstate", { cancelable: true }));
    return true;
  };
  const back = createBackEntries(win, navigation);
  let heard = 0;
  win.addEventListener("popstate", () => { heard += 1; });
  return {
    win, back, move,
    settle: async () => { for (let i = 0; i < 6; i += 1) await tick(); },
    get at() { return at; },
    get url() { return entries[at].url; },
    get heard() { return heard; },
  };
}

test("each Back closes the layer that opened last, then leaves", async () => {
  const tab = fakeTab();
  const closed = [];
  tab.back.hold(() => closed.push("drawer"));
  await tab.settle();
  tab.back.hold(() => closed.push("sheet"));
  await tab.settle();
  assert.equal(tab.at, 2);
  tab.move(-1);
  await tab.settle();
  assert.deepEqual(closed, ["sheet"]);
  tab.move(-1);
  await tab.settle();
  assert.deepEqual(closed, ["sheet", "drawer"]);
  assert.equal(tab.heard, 0, "the router hears of none of it");
  assert.equal(tab.move(-1), false);
});

test("closing another way takes the entry back, and keeps an address set meanwhile", async () => {
  for (const whileLeaving of [false, true]) {
    const tab = fakeTab();
    const release = tab.back.hold(() => assert.fail("not a Back"));
    await tab.settle();
    release();
    if (whileLeaving) await Promise.resolve();
    tab.win.history.replaceState({ tree: "b" }, "", "/?session=b");
    await tab.settle();
    assert.deepEqual([tab.at, tab.url, tab.win.history.state.tree], [0, "/?session=b", "b"]);
    assert.equal(tab.move(-1), false);
  }
});

test("a layer that replaces another in one commit takes over its entry", async () => {
  const tab = fakeTab();
  const closed = [];
  const release = tab.back.hold(() => closed.push("drawer"));
  await tab.settle();
  release();
  tab.back.hold(() => closed.push("settings"));
  await tab.settle();
  assert.equal(tab.at, 1);
  tab.move(-1);
  assert.deepEqual(closed, ["settings"]);
});

test("a layer that opens during the step back waits for the landing", async () => {
  const tab = fakeTab();
  const closed = [];
  const release = tab.back.hold(() => {});
  await tab.settle();
  release();
  await Promise.resolve();
  tab.back.hold(() => closed.push("panel"));
  await tab.settle();
  assert.equal(tab.at, 1);
  tab.move(-1);
  assert.deepEqual(closed, ["panel"]);
});

test("a layer closed under another is passed over", async () => {
  const tab = fakeTab();
  const closed = [];
  const releaseUnder = tab.back.hold(() => closed.push("under"));
  await tab.settle();
  tab.back.hold(() => closed.push("over"));
  await tab.settle();
  releaseUnder();
  await tab.settle();
  assert.equal(tab.at, 2, "the layer over it keeps its entry");
  tab.move(-1);
  await tab.settle();
  assert.deepEqual(closed, ["over"]);
  assert.equal(tab.at, 0);
});

test("Forward opens nothing and comes straight back", async () => {
  const tab = fakeTab();
  tab.back.hold(() => {});
  await tab.settle();
  tab.move(-1);
  tab.win.history.replaceState({ tree: "b" }, "", "/?session=b");
  tab.move(1);
  await tab.settle();
  assert.deepEqual([tab.at, tab.url, tab.heard], [0, "/?session=b", 0]);
});

test("levels someone else pushes over a layer stay theirs", async () => {
  const tab = fakeTab();
  const closed = [];
  const release = tab.back.hold(() => closed.push("settings"));
  await tab.settle();
  tab.win.history.pushState(tab.win.history.state, "");
  tab.win.history.pushState(tab.win.history.state, "");
  tab.move(-1);
  await tab.settle();
  assert.deepEqual([tab.at, tab.heard, closed.length], [2, 1, 0], "a level up, told to its owner");
  // Closed from inside a level, while the layer it opened over comes back.
  tab.back.drop(1);
  release();
  tab.back.hold(() => closed.push("drawer"));
  await tab.settle();
  assert.equal(tab.at, 1);
  tab.move(-1);
  await tab.settle();
  assert.deepEqual(closed, ["drawer"]);
  assert.equal(tab.at, 0);
});

test("only Chrome's own Android browser is trusted with a CloseWatcher", () => {
  const webkit = (rest, os = "Linux; Android 10; K") => `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) ${rest}`;
  const chrome = webkit("Chrome/140.0.0.0 Mobile Safari/537.36");
  assert.equal(backNeedsEntries(chrome, true), false);
  assert.equal(backNeedsEntries(chrome.replace("Mobile ", ""), true), false, "a tablet");
  assert.equal(backNeedsEntries(chrome, false), true, "before Chrome 126");
  assert.equal(backNeedsEntries(`${chrome} OPR/92.0.0.0`, true), true);
  assert.equal(backNeedsEntries(webkit("SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36"), true), true);
  assert.equal(backNeedsEntries("Mozilla/5.0 (Android 15; Mobile; rv:149.0) Gecko/149.0 Firefox/149.0", true), true);
  for (const os of ["Macintosh; Intel Mac OS X 10_15_7", "iPhone; CPU iPhone OS 18_0 like Mac OS X"]) {
    assert.equal(backNeedsEntries(webkit("Chrome/140.0.0.0 Safari/537.36 OPR/92.0.0.0", os), false), false);
  }
});
