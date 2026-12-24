import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useNoticeQueue } = await jiti.import("./useNoticeQueue.ts");
const { MAX_NOTICES, NOTICE_EXIT_ANIMATION_MS, NOTICE_VISIBLE_MS } = await jiti.import("../lib/notice-queue.ts");

function setup(t) {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const saved = globalThis.document;
  globalThis.document = page;
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const hook = renderHook(useNoticeQueue);
  t.after(() => {
    hook.unmount();
    mock.timers.reset();
    globalThis.document = saved;
  });
  return {
    say: (message) => { hook.result.addNotice({ message }); hook.flush(); },
    /** Lets `ms` pass; every timer that falls due renders before the next. */
    pass: (ms) => { for (let left = ms; left > 0; left -= 10) { mock.timers.tick(Math.min(10, left)); hook.flush(); } },
    show: (visible) => {
      page.visibilityState = visible ? "visible" : "hidden";
      page.dispatchEvent(new Event("visibilitychange"));
      hook.flush();
    },
    shown: () => hook.result.notices.filter((notice) => !notice.exiting).map((notice) => notice.message),
  };
}

test("a notice shows for its time, then leaves", (t) => {
  const { say, pass, shown } = setup(t);
  say("Saved");
  pass(NOTICE_VISIBLE_MS - 10);
  assert.deepEqual(shown(), ["Saved"]);
  pass(10);
  assert.deepEqual(shown(), []);
});

test("a hidden page holds the countdown, and its return goes on from what was left", (t) => {
  const { say, pass, show, shown } = setup(t);
  say("The run failed");
  pass(1_000);
  show(false);
  pass(60_000);
  assert.deepEqual(shown(), ["The run failed"], "nobody could read it meanwhile");
  show(true);
  pass(NOTICE_VISIBLE_MS - 1_010);
  assert.deepEqual(shown(), ["The run failed"]);
  pass(10);
  assert.deepEqual(shown(), []);
});

test("the newest notices of a hidden page wait for the reader, no more than the shelf holds", (t) => {
  const { say, pass, show, shown } = setup(t);
  show(false);
  for (let i = 1; i <= MAX_NOTICES + 3; i += 1) say(`notice ${i}`);
  pass((NOTICE_EXIT_ANIMATION_MS + 10) * 4);
  const newest = ["notice 4", "notice 5", "notice 6", "notice 7", "notice 8"];
  assert.deepEqual(shown(), newest);
  pass(60_000);
  assert.deepEqual(shown(), newest);
  show(true);
  pass(NOTICE_VISIBLE_MS);
  assert.deepEqual(shown(), newest.slice(1), "each then gets its time, oldest first");
});
