import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { forgetRequestedCwd } = await jiti.import("@/lib/forget-requested-cwd");
const { getTabOpen, setTabOpenNewSession } = await jiti.import("@/lib/tab-session");

/** A tab's sessionStorage, as the browser gives it. */
function installSessionStorage() {
  const values = new Map();
  globalThis.window = {
    sessionStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: (key) => values.delete(key),
    },
  };
}

function forgetter(location) {
  const replaced = [];
  const router = { replace: (url, options) => replaced.push({ url, scroll: options?.scroll }) };
  return { forget: (cwd) => forgetRequestedCwd(cwd, router, location), replaced };
}

test("a folder that is gone stops being remembered, in the tab and in the address (#1879)", (t) => {
  installSessionStorage();
  t.after(() => { delete globalThis.window; });
  setTabOpenNewSession("/tmp/gone");
  const linked = forgetter({ pathname: "/pi/", search: "?cwd=%2Ftmp%2Fgone&sidebar=collapsed" });
  linked.forget("/tmp/gone");
  assert.equal(getTabOpen(), null, "the tab's composer for it is forgotten");
  // The instance's path and the other parameters stay.
  assert.deepEqual(linked.replaced, [{ url: "/pi/?sidebar=collapsed", scroll: false }]);

  // Restored from this tab's memory: the address has nothing to drop.
  setTabOpenNewSession("/tmp/gone");
  const remembered = forgetter({ pathname: "/", search: "" });
  remembered.forget("/tmp/gone");
  assert.equal(getTabOpen(), null);
  assert.deepEqual(remembered.replaced, []);
});

test("only the typed missing-folder answer forgets the folder, not any failure (#1879)", () => {
  const start = source.indexOf('fetch("/api/cwd/validate"');
  const end = source.indexOf("}, [initialNavigation, router]);", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const effect = source.slice(source.lastIndexOf("useEffect(", start), end);
  assert.match(effect, /missing = missingCwdFromBody\(data\) !== null;/);
  assert.match(effect, /if \(missing\) forgetRequestedCwd\(requestedCwd, router\);/);
  assert.equal(effect.match(/forgetRequestedCwd\(/g).length, 1);
});
