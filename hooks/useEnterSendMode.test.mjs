import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, Script } from "node:vm";
import ts from "typescript";

// The hook and the store it is built on (useStoredChoice.ts), compiled to run
// in a sandbox whose other imports are React and a stand-in useIsMobile.
const compile = (file) => new Script(`(function (exports, require) {\n${ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText}\n})`);
const script = compile("./useEnterSendMode.ts");
const storeScript = compile("./useStoredChoice.ts");
const KEY = "pi-enter-send-mode";

// A fresh module per fixture: the store caches the choice at module level.
function fixture({ initial = {}, mobile = false, server = false } = {}) {
  const stored = new Map(Object.entries(initial));
  let unsubscribe = null;
  const react = {
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot) {
      if (server) return getServerSnapshot();
      unsubscribe ??= subscribe(() => {});
      return getSnapshot();
    },
  };
  const context = createContext({
    ...(!server && {
      window: {
        localStorage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
        addEventListener() {},
        removeEventListener() {},
      },
    }),
  });
  const viewport = { mobile };
  const require = (id) => {
    if (id === "react") return react;
    if (id === "./useStoredChoice") return run(storeScript);
    if (id === "./useIsMobile") return { useIsMobile: () => (server ? false : viewport.mobile) };
    throw new Error(`Unexpected import ${id}`);
  };
  const run = (moduleScript) => {
    const moduleExports = {};
    moduleScript.runInContext(context)(moduleExports, require);
    return moduleExports;
  };
  return { ...run(script), stored, viewport };
}

test("without a choice on this browser, Enter sends on a desktop and Ctrl/Cmd+Enter on a phone", () => {
  assert.equal(fixture().useEnterSendMode(), "enter");
  assert.equal(fixture({ mobile: true }).useEnterSendMode(), "ctrlEnter");
  assert.equal(fixture({ mobile: true, initial: { [KEY]: "bogus" } }).useEnterSendMode(), "ctrlEnter");
  assert.equal(fixture({ server: true, initial: { [KEY]: "ctrlEnter" } }).useEnterSendMode(), "enter");
});

test("a Send key chosen on this browser applies on a phone too (#1993)", () => {
  assert.equal(fixture({ mobile: true, initial: { [KEY]: "enter" } }).useEnterSendMode(), "enter");
  assert.equal(fixture({ initial: { [KEY]: "ctrlEnter" } }).useEnterSendMode(), "ctrlEnter");

  const phone = fixture({ mobile: true });
  phone.setEnterSendMode("enter");
  assert.equal(phone.stored.get(KEY), "enter", "picking Enter on a phone is stored");
  assert.equal(phone.useEnterSendMode(), "enter");

  const desktop = fixture();
  desktop.setEnterSendMode("enter");
  assert.equal(desktop.stored.get(KEY), "enter", "picking the option already shown makes it explicit");
  desktop.viewport.mobile = true;
  assert.equal(desktop.useEnterSendMode(), "enter", "an explicit Enter holds at a phone's width");
});

test("the effective mode is the stored choice, else the device's default", () => {
  const { effectiveEnterSendMode } = fixture();
  assert.equal(effectiveEnterSendMode("unset", false), "enter");
  assert.equal(effectiveEnterSendMode("unset", true), "ctrlEnter");
  assert.equal(effectiveEnterSendMode("enter", true), "enter");
  assert.equal(effectiveEnterSendMode("ctrlEnter", false), "ctrlEnter");
});
