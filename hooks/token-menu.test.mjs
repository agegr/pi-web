import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// useTokenMenu: the slash, @ and # menus of the composer follow their token in the draft.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useTokenMenu } = await jiti.import("./useTokenMenu.ts");

const render = (tokenKey, itemCount) => {
  const props = { tokenKey, itemCount };
  const hook = renderHook(({ tokenKey: key, itemCount: count }) => useTokenMenu(key, count), props);
  return {
    hook,
    rerender: (next) => { Object.assign(props, next); hook.rerender({ ...props }); },
  };
};

test("a token opens the menu on its first row; no token, no menu", () => {
  const { hook, rerender } = render(null, 3);
  assert.equal(hook.result.open, false);
  rerender({ tokenKey: "@a" });
  assert.equal(hook.result.open, true);
  assert.equal(hook.result.index, 0);
});

test("Esc closes the menu until the token changes, even back to the one it closed on", () => {
  const { hook, rerender } = render("@a", 3);
  hook.result.select(2);
  hook.flush();
  hook.result.close();
  hook.flush();
  assert.equal(hook.result.open, false);
  rerender({ tokenKey: "@a" });
  assert.equal(hook.result.open, false);

  rerender({ tokenKey: "@ab" });
  assert.equal(hook.result.open, true);
  assert.equal(hook.result.index, 0);
  hook.result.close();
  hook.flush();
  // Typing a character and deleting it again is a change: the menu comes back.
  rerender({ tokenKey: "@a" });
  assert.equal(hook.result.open, true);
});

test("the selection stays within the rows there are", () => {
  const { hook, rerender } = render("/c", 5);
  hook.result.select(4);
  hook.flush();
  assert.equal(hook.result.index, 4);
  rerender({ itemCount: 2 });
  assert.equal(hook.result.index, 1);
  // The rows coming back leave the selection where the shorter list put it.
  rerender({ itemCount: 5 });
  assert.equal(hook.result.index, 1);
  rerender({ itemCount: 0 });
  assert.equal(hook.result.index, 0);
  rerender({ itemCount: 5 });
  assert.equal(hook.result.index, 0);
});
