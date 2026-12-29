import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// A stand-in for React's hooks: one slot per hook call, effects run in the
// render that schedules them and their cleanup before the next run.
const react = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-debounced-"))), "react.mjs");
fs.writeFileSync(react, `
  const slots = [];
  let cursor = 0;
  export function resetForRender() { cursor = 0; }
  export function resetAll() { slots.length = 0; }
  export function useState(initial) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
    return [slots[i], (value) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
  }
  export function useEffect(effect, deps) {
    const i = cursor++;
    const previous = slots[i];
    const changed = !previous || deps.some((dep, k) => dep !== previous.deps[k]);
    if (changed) {
      previous?.cleanup?.();
      slots[i] = { deps, cleanup: effect() };
    }
  }
`);
test.after(() => fs.rmSync(path.dirname(react), { recursive: true, force: true }));

const jiti = createJiti(import.meta.url, { alias: { react }, interopDefault: true, moduleCache: false });
const { useDebouncedQuery } = await jiti.import("./useDebouncedQuery.ts");
const React = await import(pathToFileURL(react).href);
test.beforeEach(() => React.resetAll());

/** Calls the hook once with `url`, as a render would, returning what the composer reads. */
function useHook(url) {
  React.resetForRender();
  return useDebouncedQuery(url, 5);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A fetch that records calls and resolves on demand. */
function fetchStub(response = () => ({ ok: true, json: async () => ({ value: 1 }) })) {
  const calls = [];
  globalThis.fetch = (url, { signal }) => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    calls.push({ url, signal, resolve: () => resolve(response()) });
    return promise;
  };
  test.after(() => { delete globalThis.fetch; });
  return calls;
}

test("null disables it: nothing loads, nothing is fetched", async () => {
  const calls = fetchStub();
  assert.deepEqual(useHook(null), { data: null, failed: false, loading: false });
  await sleep(20);
  assert.equal(calls.length, 0);
});

test("one request per paused URL; the answer belongs to that URL only", async () => {
  const calls = fetchStub();
  assert.equal(useHook("/a").loading, true);
  assert.equal(useHook("/a").loading, true, "a rerender before the pause does not fetch again");
  await sleep(15);
  assert.deepEqual(calls.map((call) => call.url), ["/a"]);
  assert.equal(useHook("/a").loading, true, "in flight until it settles");
  calls[0].resolve();
  await sleep(0);
  assert.deepEqual(useHook("/a"), { data: { value: 1 }, failed: false, loading: false });
  // A new URL: the old answer is not shown for it, and its request starts.
  assert.deepEqual(useHook("/b"), { data: null, failed: false, loading: true });
  await sleep(15);
  assert.deepEqual(calls.map((call) => call.url), ["/a", "/b"]);
  // Back to the answered URL: its answer shows at once, while one fresh
  // request replaces it (the effect reruns on every change of URL).
  assert.deepEqual(useHook("/a"), { data: { value: 1 }, failed: false, loading: false });
  await sleep(15);
  assert.deepEqual(calls.map((call) => call.url), ["/a", "/b", "/a"]);
});

test("a replaced URL's request is aborted and its late answer ignored", async () => {
  const calls = fetchStub();
  useHook("/a");
  await sleep(15);
  assert.equal(calls.length, 1);
  useHook("/b");
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve();
  await sleep(15);
  assert.equal(calls.length, 2);
  assert.equal(useHook("/b").loading, true, "the answer for /a did not settle /b");
  calls[1].resolve();
  await sleep(0);
  assert.equal(useHook("/b").loading, false);
});

test("a failed request settles as failed instead of staying on loading", async () => {
  const calls = fetchStub(() => ({ ok: false, status: 500 }));
  useHook("/a");
  await sleep(15);
  calls[0].resolve();
  await sleep(0);
  assert.deepEqual(useHook("/a"), { data: null, failed: true, loading: false });
});
