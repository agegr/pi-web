import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { withoutCwdParameter } = await jiti.import("@/lib/initial-navigation");

function forgetter(location) {
  const start = source.indexOf("function forgetRequestedCwd(");
  const end = source.indexOf("\nexport function AppShell()", start);
  assert.notEqual(start, -1, "forgetRequestedCwd is gone");
  const cleared = [];
  const replaced = [];
  const context = vm.createContext({
    window: { location },
    withoutCwdParameter,
    clearTabOpenNewSession: (cwd) => cleared.push(cwd),
  });
  vm.runInContext(`${stripTypeScriptTypes(source.slice(start, end))}\nglobalThis.forget = forgetRequestedCwd;`, context);
  const router = { replace: (url, options) => replaced.push({ url, scroll: options?.scroll }) };
  return { forget: (cwd) => context.forget(cwd, router), cleared, replaced };
}

test("a folder that is gone stops being remembered, in the tab and in the address (#1879)", () => {
  const linked = forgetter({ pathname: "/pi/", search: "?cwd=%2Ftmp%2Fgone&sidebar=collapsed" });
  linked.forget("/tmp/gone");
  assert.deepEqual(linked.cleared, ["/tmp/gone"]);
  // The instance's path and the other parameters stay.
  assert.deepEqual(linked.replaced, [{ url: "/pi/?sidebar=collapsed", scroll: false }]);

  // Restored from this tab's memory: the address has nothing to drop.
  const remembered = forgetter({ pathname: "/", search: "" });
  remembered.forget("/tmp/gone");
  assert.deepEqual(remembered.cleared, ["/tmp/gone"]);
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
