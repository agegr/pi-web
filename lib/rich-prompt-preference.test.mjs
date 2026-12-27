import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// Compile the store, its storage helper and the React hook for a fresh sandbox per fixture.
const compile = (file) => new Script(`(function (exports, require) {\n${ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText}\n})`);
const preferenceScript = compile("../lib/rich-prompt-preference.ts");
const browserStorageScript = compile("../lib/browser-storage.ts");
const hookScript = compile("../hooks/useRichResponses.ts");
const KEY = "pi-web:rich-responses";

function fixture({ initial = {}, blocked = false, server = false, noWindow = false } = {}) {
  const stored = new Map(Object.entries(initial));
  const events = new Map();
  let unsubscribed = null;
  let notifications = 0;
  const storage = {
    getItem(key) { if (blocked) throw new Error("blocked"); return stored.get(key) ?? null; },
    setItem(key, value) { if (blocked) throw new Error("blocked"); stored.set(key, value); },
  };
  const react = {
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) {
      if (server) return getServerSnapshot();
      unsubscribed ??= subscribe(() => notifications++);
      return getSnapshot();
    },
  };
  const windowObject = {
    localStorage: storage,
    addEventListener(type, listener) {
      assert.equal(type, "storage");
      assert.equal(events.has(type), false);
      events.set(type, listener);
    },
    removeEventListener(type, listener) {
      assert.equal(events.get(type), listener);
      events.delete(type);
    },
  };
  const context = createContext({
    ...(!server && !noWindow && { window: windowObject }),
  });
  const modules = new Map();
  const require = (id) => {
    if (id === "react") return react;
    if (id === "./browser-storage") return load("browser-storage", browserStorageScript);
    if (id === "@/lib/rich-prompt-preference") return load("preference", preferenceScript);
    throw new Error(`Unexpected import ${id}`);
  };
  const load = (name, moduleScript) => {
    if (modules.has(name)) return modules.get(name);
    const moduleExports = {};
    modules.set(name, moduleExports);
    moduleScript.runInContext(context)(moduleExports, require);
    return moduleExports;
  };
  const exports = load("preference", preferenceScript);
  const hookExports = load("hook", hookScript);
  return {
    ...exports,
    ...hookExports,
    stored,
    events,
    get notifications() { return notifications; },
    unmount() { unsubscribed?.(); unsubscribed = null; },
  };
}

test("rich responses is off by default on the server and in a fresh browser", () => {
  assert.equal(fixture({ server: true }).richResponsesEnabled(), false);
  assert.equal(fixture({ server: true, initial: { [KEY]: "true" } }).useRichResponses(), false);
  assert.equal(fixture({ noWindow: true }).richResponsesEnabled(), false);
  assert.equal(fixture().richResponsesEnabled(), false);
  assert.equal(fixture({ initial: { [KEY]: "false" } }).richResponsesEnabled(), false);
  assert.equal(fixture({ initial: { [KEY]: "1" } }).richResponsesEnabled(), true);
  assert.equal(fixture({ initial: { [KEY]: "true" } }).useRichResponses(), true);
  assert.equal(fixture().useRichResponses(), false);
});

test("the switch persists, notifies consumers and keeps only the last choice", () => {
  const store = fixture();
  const seen = [];
  const stop = store.subscribeRichResponses(() => seen.push(store.richResponsesEnabled()));
  assert.equal(store.useRichResponses(), false);
  store.setRichResponsesEnabled(true);
  assert.equal(store.stored.get(KEY), "true");
  assert.equal(store.richResponsesEnabled(), true);
  assert.equal(store.useRichResponses(), true);
  assert.deepEqual(seen, [true]);
  store.setRichResponsesEnabled(true);
  assert.deepEqual(seen, [true], "the same value does not notify again");
  store.setRichResponsesEnabled(false);
  assert.equal(store.stored.get(KEY), "false");
  assert.equal(store.richResponsesEnabled(), false);
  assert.deepEqual(seen, [true, false]);
  stop();
  store.unmount();
  assert.equal(store.events.has("storage"), false);
});

test("another tab's choice, or cleared storage, is followed", () => {
  const store = fixture({ initial: { [KEY]: "true" } });
  assert.equal(store.richResponsesEnabled(), true);
  const stop = store.subscribeRichResponses(() => {});
  assert.equal(store.useRichResponses(), true);
  const onStorage = store.events.get("storage");
  store.stored.set("unrelated", "value");
  onStorage({ key: "unrelated" });
  assert.equal(store.richResponsesEnabled(), true);
  assert.equal(store.notifications, 0);
  store.stored.set(KEY, "false");
  onStorage({ key: KEY });
  assert.equal(store.richResponsesEnabled(), false);
  assert.equal(store.useRichResponses(), false);
  assert.equal(store.notifications, 1);
  store.stored.set(KEY, "true");
  onStorage({ key: KEY });
  assert.equal(store.richResponsesEnabled(), true);
  assert.equal(store.notifications, 2);
  store.stored.clear();
  onStorage({ key: null });
  assert.equal(store.richResponsesEnabled(), false);
  assert.equal(store.notifications, 3);
  stop();
  store.unmount();
});

test("another tab's change is read after nobody listened for it", () => {
  const store = fixture();
  const stop = store.subscribeRichResponses(() => {});
  stop();
  store.stored.set(KEY, "true");
  assert.equal(store.richResponsesEnabled(), true);
  assert.equal(store.useRichResponses(), true);
});

test("blocked storage leaves the default and still applies the page's choice", () => {
  const store = fixture({ blocked: true });
  assert.equal(store.richResponsesEnabled(), false);
  assert.equal(store.useRichResponses(), false);
  store.setRichResponsesEnabled(true);
  assert.equal(store.richResponsesEnabled(), true);
  assert.equal(store.useRichResponses(), true);
  assert.equal(store.notifications, 1);
  store.unmount();
  assert.equal(store.richResponsesEnabled(), true, "an unsaved choice survives remounting");
});
