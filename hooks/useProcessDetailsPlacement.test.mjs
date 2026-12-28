import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// The hook compiles with its store (useStoredChoice.ts) to run against a
// stand-in React whose useSyncExternalStore subscribes once, like a mounted component.
const compile = (file) => new Script(`(function (exports, require) {\n${ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText}\n})`);
const script = compile("./useProcessDetailsPlacement.ts");
const storeScript = compile("./useStoredChoice.ts");
const KEY = "pi-web:process-details-placement";

function fixture({ initial = {}, blocked = false, server = false } = {}) {
  const stored = new Map(Object.entries(initial));
  const events = new Map();
  let unsubscribe = null;
  let notifications = 0;
  const storage = {
    getItem(key) { if (blocked) throw new Error("blocked"); return stored.get(key) ?? null; },
    setItem(key, value) { if (blocked) throw new Error("blocked"); stored.set(key, value); },
  };
  const react = {
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) {
      if (server) return getServerSnapshot();
      unsubscribe ??= subscribe(() => notifications++);
      return getSnapshot();
    },
  };
  const context = createContext({
    ...(!server && {
      window: {
        localStorage: storage,
        addEventListener(type, listener) { assert.equal(events.has(type), false); events.set(type, listener); },
        removeEventListener(type, listener) { assert.equal(events.get(type), listener); events.delete(type); },
      },
    }),
  });
  const require = (id) => {
    if (id === "react") return react;
    if (id === "./useStoredChoice") return run(storeScript);
    throw new Error(`Unexpected import ${id}`);
  };
  const run = (moduleScript) => {
    const moduleExports = {};
    moduleScript.runInContext(context)(moduleExports, require);
    return moduleExports;
  };
  const exports = run(script);
  return {
    ...exports,
    stored,
    events,
    get notifications() { return notifications; },
    unmount() { unsubscribe?.(); unsubscribe = null; },
  };
}

test("only a saved \"panel\" moves process details to the side panel", () => {
  const store = fixture();
  for (const [raw, expected] of [[null, "inline"], ["inline", "inline"], ["panel", "panel"], ["Panel", "inline"], ["", "inline"]]) {
    assert.equal(store.parseProcessDetailsPlacement(raw), expected, String(raw));
  }
  assert.equal(store.PROCESS_DETAILS_PLACEMENT_STORAGE_KEY, KEY);
  assert.equal(store.PROCESS_DETAILS_PLACEMENT_DEFAULT, "inline");
});

test("the server renders the default without touching browser APIs", () => {
  const store = fixture({ server: true, initial: { [KEY]: "panel" } });
  assert.equal(store.useProcessDetailsPlacement(), "inline");
});

test("a saved choice is restored, and a new one is saved and announced", () => {
  const store = fixture({ initial: { [KEY]: "panel" } });
  assert.equal(store.useProcessDetailsPlacement(), "panel");
  store.setProcessDetailsPlacement("inline");
  assert.equal(store.useProcessDetailsPlacement(), "inline");
  assert.equal(store.stored.get(KEY), "inline");
  assert.equal(store.notifications, 1);
  store.setProcessDetailsPlacement("inline");
  assert.equal(store.notifications, 1, "the same choice again changes nothing");
});

test("another tab's choice for this key, or a cleared storage, is followed", () => {
  const store = fixture();
  assert.equal(store.useProcessDetailsPlacement(), "inline");
  const onStorage = store.events.get("storage");
  store.stored.set(KEY, "panel");
  onStorage({ key: "pi-web:other" });
  assert.equal(store.useProcessDetailsPlacement(), "inline", "another key is not this choice");
  assert.equal(store.notifications, 0);
  onStorage({ key: KEY });
  assert.equal(store.useProcessDetailsPlacement(), "panel");
  assert.equal(store.notifications, 1);
  store.stored.clear();
  onStorage({ key: null });
  assert.equal(store.useProcessDetailsPlacement(), "inline");
  assert.equal(store.notifications, 2);
  store.unmount();
  assert.equal(store.events.size, 0, "the last consumer stops listening");
});

test("blocked storage leaves the default, and a choice still applies for the page", () => {
  const store = fixture({ blocked: true });
  assert.equal(store.useProcessDetailsPlacement(), "inline");
  store.setProcessDetailsPlacement("panel");
  assert.equal(store.useProcessDetailsPlacement(), "panel");
  assert.equal(store.notifications, 1);
  store.unmount();
  assert.equal(store.useProcessDetailsPlacement(), "panel");
});
