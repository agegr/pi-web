import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useResponseExtensions } = await jiti.import("./useResponseExtensions.ts");
const useTestHook = (props) => useResponseExtensions(props.sessionId, props.revision);

function definition(slug = "summary") {
  return {
    type: `ext.ask_user.${slug}`,
    version: 1,
    description: "A metric card",
    fields: { score: "number" },
    template: {
      type: "card",
      props: {
        title: "Score",
        children: [{ type: "metric", props: { label: "Points", value: { field: "score" } } }],
      },
    },
    example: { score: 12 },
  };
}

const flush = async (hook) => {
  for (let index = 0; index < 6; index++) await new Promise((resolve) => setImmediate(resolve));
  hook.flush();
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function installFetch(t, handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = (url, init = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    return handler(call);
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

const jsonResponse = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  json: async () => body,
});

test("a live response extension is fetched, invalidated immediately on a new revision, and refetched", async (t) => {
  const pending = [];
  const calls = installFetch(t, () => {
    const wait = deferred();
    pending.push(wait);
    return wait.promise;
  });
  const hook = renderHook(useTestHook, { sessionId: "s1", revision: 0 });
  assert.deepEqual(hook.result, []);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^\/api\/web-plugins\?session=s1&responses=1$/);
  assert.equal(calls[0].init.cache, "no-store");
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  pending[0].resolve(jsonResponse({ responses: [definition()] }));
  await flush(hook);
  assert.deepEqual(hook.result, [definition()]);
  hook.rerender({ sessionId: "s1", revision: 0 });
  assert.equal(calls.length, 1, "an unchanged revision does not ask again");

  hook.rerender({ sessionId: "s1", revision: 1 });
  assert.deepEqual(hook.result, [], "the old revision's definitions are dropped at once");
  assert.equal(calls.length, 2, "the new revision asks again");
  assert.equal(calls[0].init.signal.aborted, true, "the old request is aborted");
  pending[1].resolve(jsonResponse({ responses: [definition("other")] }));
  await flush(hook);
  assert.deepEqual(hook.result, [definition("other")]);
});

test("a failed, malformed or non-OK request falls back to empty instead of keeping old definitions", async (t) => {
  let mode = "ok";
  installFetch(t, () => {
    if (mode === "ok") return Promise.resolve(jsonResponse({ responses: [definition()] }));
    if (mode === "reject") return Promise.reject(new Error("offline"));
    if (mode === "http") return Promise.resolve(jsonResponse({ responses: [definition()] }, { ok: false, status: 500 }));
    if (mode === "invalid") return Promise.resolve(jsonResponse({ responses: [{ type: "ext.ask_user.bad" }] }));
    return Promise.resolve({ ok: true, json: async () => { throw new Error("bad json"); } });
  });
  const hook = renderHook(useTestHook, { sessionId: "s1", revision: 0 });
  await flush(hook);
  assert.deepEqual(hook.result, [definition()]);

  let revision = 0;
  for (mode of ["reject", "http", "invalid", "json"]) {
    revision += 1;
    hook.rerender({ sessionId: "s1", revision });
    assert.deepEqual(hook.result, [], `dropped at once for ${mode}`);
    await flush(hook);
    assert.deepEqual(hook.result, [], `stays empty for ${mode}`);
  }
});

test("an old request resolving or failing after a newer one cannot overwrite it", async (t) => {
  const pending = [];
  const calls = installFetch(t, () => {
    const wait = deferred();
    pending.push(wait);
    return wait.promise;
  });
  const hook = renderHook(useTestHook, { sessionId: "s1", revision: 0 });
  hook.rerender({ sessionId: "s1", revision: 1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.signal.aborted, true);

  pending[1].resolve(jsonResponse({ responses: [definition("newer")] }));
  await flush(hook);
  assert.deepEqual(hook.result, [definition("newer")]);

  pending[0].resolve(jsonResponse({ responses: [definition("older")] }));
  await flush(hook);
  assert.deepEqual(hook.result, [definition("newer")], "the stale response was ignored");

  // An older rejection also cannot clear a newer result.
  const newer = [];
  installFetch(t, () => {
    const wait = deferred();
    newer.push(wait);
    return wait.promise;
  });
  hook.rerender({ sessionId: "s1", revision: 2 });
  assert.deepEqual(hook.result, []);
  hook.rerender({ sessionId: "s1", revision: 3 });
  newer[1].resolve(jsonResponse({ responses: [definition("newest")] }));
  await flush(hook);
  assert.deepEqual(hook.result, [definition("newest")]);
  newer[0].reject(new Error("old failure"));
  await flush(hook);
  assert.deepEqual(hook.result, [definition("newest")]);
});

test("cancellation, unmount and switching sessions abort old requests and ignore late responses", async (t) => {
  const pending = [];
  const calls = installFetch(t, () => {
    const wait = deferred();
    pending.push(wait);
    return wait.promise;
  });
  const hook = renderHook(useTestHook, { sessionId: "s1", revision: 0 });
  hook.rerender({ sessionId: "s2", revision: 0 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.signal.aborted, true);
  assert.deepEqual(hook.result, []);

  pending[0].resolve(jsonResponse({ responses: [definition("s1")] }));
  await flush(hook);
  assert.deepEqual(hook.result, [], "s1's response does not reach s2");
  pending[1].resolve(jsonResponse({ responses: [definition("s2")] }));
  await flush(hook);
  assert.deepEqual(hook.result, [definition("s2")]);

  const third = deferred();
  const thirdCalls = installFetch(t, () => third.promise);
  hook.rerender({ sessionId: "s3", revision: 0 });
  assert.equal(thirdCalls.at(-1).init.signal.aborted, false);
  hook.unmount();
  assert.equal(thirdCalls.at(-1).init.signal.aborted, true);
  third.resolve(jsonResponse({ responses: [definition("late")] }));
  await flush(hook);
  assert.deepEqual(hook.result, []);
});

test("no session makes no request and returns empty", async (t) => {
  const calls = installFetch(t, () => Promise.resolve(jsonResponse({ responses: [definition()] })));
  const hook = renderHook(useTestHook, { sessionId: undefined, revision: 0 });
  await flush(hook);
  assert.equal(calls.length, 0);
  assert.deepEqual(hook.result, []);
});
