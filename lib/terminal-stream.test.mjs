import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) } });
const { createTerminalStream } = await jiti.import("./terminal-stream.ts");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const sources = [];
  const stream = createTerminalStream((url) => {
    const source = { url, closed: false, close() { this.closed = true; } };
    sources.push(source);
    return source;
  }, () => true);
  const listener = (log, offset) => ({
    offset: () => offset,
    open: () => log.push("open"),
    event: (event) => log.push(event.type),
    down: () => log.push("down"),
  });
  return { sources, stream, listener };
}

test("terminals share one stream, reopened with their offsets when the set changes", async () => {
  const { sources, stream, listener } = harness();
  const a = [], b = [];
  stream.subscribe("a", listener(a, 7));
  stream.subscribe("b", listener(b, undefined));
  await tick();
  assert.equal(sources.length, 1, "a burst opens once");
  assert.deepEqual(new URL(sources[0].url, "http://x").searchParams.getAll("t"), ["a:7", "b"]);
  sources[0].onopen();
  sources[0].onmessage({ data: JSON.stringify({ id: "b", type: "output", data: "x", offset: 1 }) });
  assert.deepEqual([a, b], [["open"], ["open", "output"]]);

  const closeC = stream.subscribe("c", listener([], undefined));
  await tick();
  assert.equal(sources[0].closed, true);
  sources[1].onopen();
  assert.deepEqual([a, b], [["open"], ["open", "output"]], "an attached terminal is not told it reconnected");

  closeC();
  stream.subscribe("b", listener(b, 1))();
  stream.subscribe("a", listener(a, 7))();
  await tick();
  assert.equal(sources.length, 2);
  assert.equal(sources[1].closed, true, "the last terminal gone closes the stream");
});

test("a dropped stream reports down and reopens by itself", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sources, stream, listener } = harness();
  const a = [];
  stream.subscribe("a", listener(a, 3));
  await tick();
  sources[0].onopen();
  sources[0].onerror();
  assert.equal(sources[0].closed, true, "never the browser's own retry with stale offsets");
  t.mock.timers.tick(2_000);
  sources[1].onopen();
  assert.deepEqual(a, ["open", "down", "open"]);
});
