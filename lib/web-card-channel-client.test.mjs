import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { openWebCardChannel } = await jiti.import("./web-card-channel-client.ts");
const { ChannelMessageReader } = await jiti.import("./web-card-channel.ts");

/** A card's channel over a line whose requests take `line.trip` ms, on a clock of the test's own. */
async function open(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const line = { trip: 90 };
  const posts = [];
  let down;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (init.method !== "POST") return Promise.resolve(new Response(new ReadableStream({ start: (controller) => { down = controller; } })));
    const got = [];
    new ChannelMessageReader((message) => got.push(message[0])).push(init.body);
    posts.push({ at: Date.now(), seq: Number(init.headers["X-Channel-Seq"]), got });
    return new Promise((resolve) => setTimeout(() => resolve(new Response(null, { status: 204 })), line.trip));
  });
  const heard = [];
  const port = { postMessage: (message) => heard.push(message), close() {} };
  const close = openWebCardChannel("session", "request", port);
  t.after(close);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  down.enqueue(new Uint8Array(4));
  await settle();
  assert.deepEqual(heard, ["open"]);
  let next = 0;
  const send = async () => {
    port.onmessage({ data: Uint8Array.of(next++).buffer });
    await settle();
  };
  /** Lets `ms` pass, the card sending every `every` ms of them. */
  const pass = async (ms, every = Infinity) => {
    for (let at = 1; at <= ms; at++) {
      t.mock.timers.tick(1);
      await settle();
      if (at % every === 0) await send();
    }
  };
  return { close, line, pass, posts, send };
}

test("what a card sends after a pause goes at once", async (t) => {
  const { pass, posts, send } = await open(t);
  for (let turn = 0; turn < 3; turn++) {
    const now = Date.now();
    await send();
    assert.equal(posts.at(-1).at, now);
    await pass(200);
  }
  assert.equal(posts.length, 3);
});

test("a card that sends all the time has its requests spread over the round trip, with nothing lost", async (t) => {
  const { line, pass, posts } = await open(t);
  await pass(1000, 8);
  const gaps = () => posts.slice(-9).map((post, i, last) => post.at - (last[i - 1]?.at ?? 0)).slice(1);
  assert.ok(gaps().every((gap) => gap >= 28 && gap <= 40), `90 ms, by thirds: ${gaps()}`);
  // The line gets slower, and the gaps follow.
  line.trip = 240;
  await pass(3000, 8);
  assert.ok(gaps().every((gap) => gap >= 70 && gap <= 95), `240 ms, by thirds: ${gaps()}`);
  await pass(300);
  assert.deepEqual(posts.map(({ seq }) => seq), posts.map((_, i) => i + 1));
  assert.deepEqual(posts.flatMap(({ got }) => got), Array.from({ length: 500 }, (_, i) => i % 256));
});

test("a request whose turn has not come does not go once the channel is closed", async (t) => {
  const { close, pass, posts, send } = await open(t);
  await send();
  await pass(100);
  await send();
  await send();
  assert.equal(posts.length, 2);
  close();
  await pass(200);
  assert.equal(posts.length, 2);
});
