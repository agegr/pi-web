import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { createPushStream } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./push-stream.ts");

function harness({ mayKeep = () => true, online = () => true } = {}) {
  const sources = [];
  const notices = [];
  const stream = createPushStream((notice) => notices.push(notice.title), {
    openSource: (url) => {
      const source = { query: new URL(url, "http://x").searchParams, closed: false, close() { this.closed = true; } };
      sources.push(source);
      return source;
    },
    mayKeep,
    online,
  });
  return { sources, notices, stream, say: (event) => sources.at(-1).onmessage({ data: JSON.stringify(event) }) };
}

test("goes on after a drop from the last notification it got", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sources, notices, stream, say } = harness();
  stream.start("en");
  stream.start("en");
  assert.equal(sources.length, 1, "started once");
  assert.equal(sources[0].query.get("after"), null);
  say({ at: 5 });
  assert.deepEqual(notices, [], "the first event only says where it stands");
  say({ at: 9, kind: "turnComplete", title: "B" });
  assert.deepEqual(notices, ["B"]);

  sources[0].onerror();
  assert.equal(sources[0].closed, true);
  t.mock.timers.tick(2_000);
  assert.equal(sources[1].query.get("after"), "9");
  // Unreachable: each try waits longer, until something says that it may work again.
  sources[1].onerror();
  t.mock.timers.tick(2_000);
  assert.equal(sources.length, 2);
  t.mock.timers.tick(2_000);
  assert.equal(sources.length, 3);
  sources[2].onerror();
  stream.retryNow();
  assert.equal(sources.length, 4);
  stream.retryNow();
  assert.equal(sources.length, 4, "a stream under way stays");

  stream.start("zh-CN");
  assert.equal(sources[3].closed, true);
  assert.equal(sources[4].query.get("locale"), "zh-CN");
  stream.stop();
  stream.retryNow();
  t.mock.timers.tick(120_000);
  assert.equal(sources.length, 5, "stopped for good");
});

test("switched off and on again: what was told meanwhile stays untold", () => {
  const { sources, stream, say } = harness();
  stream.start("en");
  say({ at: 9, kind: "turnComplete", title: "B" });
  stream.stop();
  stream.start("en");
  assert.equal(sources[1].query.get("after"), null);
});

test("lets go where it would hold one of the browser's six connections", () => {
  const { sources, stream } = harness({ mayKeep: () => false });
  stream.start("en");
  sources[0].onopen();
  assert.equal(sources[0].closed, true);
  stream.retryNow();
  assert.equal(sources.length, 1);
});

test("offline: opens once the browser is back", () => {
  let online = false;
  const { sources, stream } = harness({ online: () => online });
  stream.start("en");
  assert.equal(sources.length, 0);
  online = true;
  stream.retryNow();
  assert.equal(sources.length, 1);
});
