import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// The hook, the store it is built on and the switches' keys, compiled to run
// in a sandbox whose only other import is React.
const compile = (file) => new Script(`(function (exports, require) {\n${ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText}\n})`);
const script = compile("./useNotificationPreferences.ts");
const storeScript = compile("./useStoredChoice.ts");
const preferencesScript = compile("../lib/notification-preferences.ts");
const KEYS = {
  enabled: "pi-web:notifications",
  turnComplete: "pi-web:notify-turn-complete",
  needsInput: "pi-web:notify-needs-input",
};

// A fresh module per fixture: each store caches its switch at module level.
// The stand-in useSyncExternalStore subscribes each store once, as a mounted
// component does, and renders the server snapshot where there is no window.
function fixture({ initial = {}, server = false } = {}) {
  const stored = new Map(Object.entries(initial));
  const subscriptions = new Map();
  const listeners = new Set();
  const react = {
    useMemo: (factory) => factory(),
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
          getItem: (key) => stored.get(key) ?? null,
          setItem: (key, value) => stored.set(key, value),
        },
        addEventListener: (_type, listener) => listeners.add(listener),
        removeEventListener: (_type, listener) => listeners.delete(listener),
      },
    }),
  });
  const require = (id) => {
    if (id === "react") return react;
    if (id === "./useStoredChoice") return run(storeScript);
    if (id === "@/lib/notification-preferences") return run(preferencesScript);
    throw new Error(`Unexpected import ${id}`);
  };
  const run = (moduleScript) => {
    const moduleExports = {};
    moduleScript.runInContext(context)(moduleExports, require);
    return moduleExports;
  };
  return { ...run(script), stored, listeners };
}

const plain = (value) => ({ ...value });

test("every switch is on for a browser that never chose", () => {
  const store = fixture();
  assert.deepEqual(plain(store.useNotificationPreferences()), { enabled: true, turnComplete: true, needsInput: true });
  assert.deepEqual(plain(fixture({ server: true, initial: { [KEYS.enabled]: "false" } }).useNotificationPreferences()), {
    enabled: true, turnComplete: true, needsInput: true,
  });
});

test("a switch turned off is saved per key and restored", () => {
  const store = fixture({ initial: { [KEYS.needsInput]: "false" } });
  assert.deepEqual(plain(store.useNotificationPreferences()), { enabled: true, turnComplete: true, needsInput: false });

  store.setNotificationPreference("turnComplete", false);
  store.setNotificationPreference("enabled", false);
  assert.equal(store.stored.get(KEYS.turnComplete), "false");
  assert.equal(store.stored.get(KEYS.enabled), "false");
  assert.deepEqual(plain(store.useNotificationPreferences()), { enabled: false, turnComplete: false, needsInput: false });

  // The master back on keeps the kinds as they were.
  store.setNotificationPreference("enabled", true);
  assert.equal(store.stored.get(KEYS.enabled), "true");
  assert.deepEqual(plain(store.useNotificationPreferences()), { enabled: true, turnComplete: false, needsInput: false });
});

test("another tab's switch is followed", () => {
  const store = fixture();
  assert.equal(store.useNotificationPreferences().enabled, true);
  store.stored.set(KEYS.enabled, "false");
  for (const listener of store.listeners) listener({ key: KEYS.enabled });
  assert.equal(store.useNotificationPreferences().enabled, false);
});

test("outside a render the stored switches are read, not the server's all-on snapshot", () => {
  const store = fixture({ initial: { [KEYS.enabled]: "false", [KEYS.needsInput]: "false" } });
  assert.deepEqual(plain(store.getNotificationPreferences()), { enabled: false, turnComplete: true, needsInput: false });
});
