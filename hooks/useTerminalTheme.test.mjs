import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// The hook, the choice store it is built on and the theme rules, compiled to
// run in a sandbox whose only other import is React.
const compile = (file) => new Script(`(function (exports, require) {\n${ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText}\n})`);
const hookScript = compile("./useTerminalTheme.ts");
const storeScript = compile("./useStoredChoice.ts");
const themeScript = compile("../lib/terminal-theme.ts");

const STORAGE_KEY = "pi-web:terminal-theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

// A fresh module per fixture: the stored choice is cached at module level.
// The stand-in useSyncExternalStore subscribes each store once, as a mounted
// component does, and renders the server snapshot where there is no window.
function fixture({ stored, system = "light", server = false } = {}) {
  let dark = system === "dark";
  const storage = new Map(stored === undefined ? [] : [[STORAGE_KEY, stored]]);
  const subscriptions = new Map();
  const mediaListeners = new Set();
  const targetListeners = new Map();
  const add = (prefix) => (type, listener) => {
    const key = `${prefix}:${type}`;
    if (!targetListeners.has(key)) targetListeners.set(key, new Set());
    targetListeners.get(key).add(listener);
  };
  const remove = (prefix) => (type, listener) => targetListeners.get(`${prefix}:${type}`)?.delete(listener);
  const react = {
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) {
      if (server) return getServerSnapshot();
      if (!subscriptions.has(subscribe)) subscriptions.set(subscribe, subscribe(() => {}));
      return getSnapshot();
    },
  };
  const context = createContext({
    ...(!server && {
      window: {
        localStorage: {
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => storage.set(key, value),
        },
        matchMedia: (query) => {
          assert.equal(query, DARK_QUERY);
          return {
            get matches() { return dark; },
            addEventListener: (type, listener) => { if (type === "change") mediaListeners.add(listener); },
            removeEventListener: (type, listener) => { if (type === "change") mediaListeners.delete(listener); },
          };
        },
        addEventListener: add("window"),
        removeEventListener: remove("window"),
      },
      document: {
        visibilityState: "visible",
        addEventListener: add("document"),
        removeEventListener: remove("document"),
      },
    }),
  });
  const require = (id) => {
    if (id === "react") return react;
    if (id === "./useStoredChoice") return run(storeScript);
    if (id === "@/lib/terminal-theme") return run(themeScript);
    throw new Error(`Unexpected import ${id}`);
  };
  const run = (moduleScript) => {
    const moduleExports = {};
    moduleScript.runInContext(context)(moduleExports, require);
    return moduleExports;
  };
  const setSystem = (scheme) => {
    dark = scheme === "dark";
    for (const listener of mediaListeners) listener({ matches: dark });
  };
  const emit = (prefix, type, event) => {
    for (const listener of targetListeners.get(`${prefix}:${type}`) ?? []) listener(event);
  };
  return { ...run(hookScript), storage, mediaListeners, setSystem, emit };
}

const plain = (value) => ({ ...value });

test("a terminal that never chose follows the system's scheme", () => {
  assert.deepEqual(plain(fixture({ system: "dark" }).useTerminalTheme()), { preference: "auto", theme: "dark", nextPreference: "light" });
  assert.deepEqual(plain(fixture({ system: "light" }).useTerminalTheme()), { preference: "auto", theme: "light", nextPreference: "light" });
});

test("a scheme change switches an auto terminal live, and leaves a pinned one alone", () => {
  const auto = fixture({ system: "light" });
  assert.equal(auto.useTerminalTheme().theme, "light");
  auto.setSystem("dark");
  assert.equal(auto.useTerminalTheme().theme, "dark");
  // A browser that missed the change while backgrounded catches up on focus.
  auto.setSystem("light");
  auto.emit("window", "focus", {});
  assert.equal(auto.useTerminalTheme().theme, "light");

  const pinned = fixture({ stored: "dark", system: "light" });
  pinned.setSystem("dark");
  pinned.setSystem("light");
  assert.deepEqual(plain(pinned.useTerminalTheme()), { preference: "dark", theme: "dark", nextPreference: "auto" });
});

test("a choice is saved and restored, and each click moves to the next mode", () => {
  const store = fixture({ system: "dark" });
  assert.equal(store.useTerminalTheme().preference, "auto");
  store.setTerminalTheme("light");
  assert.equal(store.storage.get(STORAGE_KEY), "light");
  assert.deepEqual(plain(store.useTerminalTheme()), { preference: "light", theme: "light", nextPreference: "dark" });
  store.setTerminalTheme("dark");
  assert.deepEqual(plain(store.useTerminalTheme()), { preference: "dark", theme: "dark", nextPreference: "auto" });
  assert.deepEqual(plain(fixture({ stored: "light", system: "dark" }).useTerminalTheme()), { preference: "light", theme: "light", nextPreference: "dark" });
});

test("another tab's choice is followed", () => {
  const store = fixture({ system: "light" });
  assert.equal(store.useTerminalTheme().theme, "light");
  store.storage.set(STORAGE_KEY, "dark");
  store.emit("window", "storage", { key: STORAGE_KEY });
  assert.deepEqual(plain(store.useTerminalTheme()), { preference: "dark", theme: "dark", nextPreference: "auto" });
});

test("the server renders the light palette in auto, as the app's own theme does", () => {
  assert.deepEqual(plain(fixture({ server: true, stored: "dark" }).useTerminalTheme()), { preference: "auto", theme: "light", nextPreference: "light" });
});
