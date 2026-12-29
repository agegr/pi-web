import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const {
  ChannelMessageReader,
  encodeChannelMessages,
  WEB_CARD_CHANNEL_MAX_MESSAGE,
  WebCardChannels,
} = await jiti.import("./web-card-channel.ts");

const ID = "a".repeat(32);
const text = (value) => new TextEncoder().encode(value);
const words = (bytes) => new TextDecoder().decode(bytes);

/** A page's end: the messages that came down, and whether the stream has ended. */
function pageEnd(stream) {
  const got = [];
  const messages = new ChannelMessageReader((message) => got.push(words(message)));
  const ended = (async () => {
    for await (const chunk of stream) messages.push(chunk);
  })();
  return { got, ended };
}

/** An extension's end, and the channels around it. */
function open({ connect, signal = new AbortController().signal } = {}) {
  const errors = [];
  const channels = new WebCardChannels((requestId, error) => errors.push([requestId, error.message]));
  const heard = [];
  let closed = 0;
  let connection;
  const stream = channels.connect("request", ID, connect ?? ((given) => {
    connection = given;
    return { onMessage: (message) => heard.push(words(message)), onClose: () => { closed += 1; } };
  }), signal);
  return { channels, errors, heard, stream, connection, closed: () => closed };
}

test("messages keep their bounds however their bytes are cut, and an empty one is no message", () => {
  const got = [];
  const reader = new ChannelMessageReader((message) => got.push(words(message)));
  const bytes = encodeChannelMessages([text("one"), new Uint8Array(0), text("two and more")]);
  for (const byte of bytes) reader.push(Uint8Array.of(byte));
  assert.deepEqual(got, ["one", "two and more"]);
  assert.equal(reader.isWhole, true);
  reader.push(Uint8Array.of(5, 0));
  assert.equal(reader.isWhole, false);
  assert.throws(() => new ChannelMessageReader(() => {}).push(Uint8Array.of(255, 255, 255, 255)), /channel message of/);
});

test("the extension's messages reach the page, until either end closes", async () => {
  const { connection, stream, closed } = open();
  const page = pageEnd(stream);
  assert.equal(connection.send(text("hello")), true);
  assert.throws(() => connection.send(new Uint8Array(WEB_CARD_CHANNEL_MAX_MESSAGE + 1)), RangeError);
  connection.close();
  await page.ended;
  assert.deepEqual(page.got, ["hello"]);
  assert.equal(connection.send(text("late")), false);
  assert.equal(closed(), 1);
});

test("the page's requests are taken in the order it sent them", async () => {
  const { channels, heard } = open();
  const late = channels.receive("request", ID, 2, encodeChannelMessages([text("c")]));
  assert.deepEqual(heard, []);
  assert.equal(await channels.receive("request", ID, 1, encodeChannelMessages([text("a"), text("b")])), "taken");
  assert.equal(await late, "taken");
  assert.deepEqual(heard, ["a", "b", "c"]);
  assert.equal(await channels.receive("another request", ID, 3, encodeChannelMessages([text("d")])), "gone");
  assert.equal(await channels.receive("request", "b".repeat(32), 1, encodeChannelMessages([text("d")])), "gone");
});

test("a request that never comes ends the channel, and nothing after it is taken", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { channels, heard, closed } = open();
  const held = channels.receive("request", ID, 2, encodeChannelMessages([text("after")]));
  t.mock.timers.tick(10_000);
  assert.equal(await held, "lost");
  assert.deepEqual(heard, []);
  assert.equal(closed(), 1);
});

test("bytes that are no message end the channel", async () => {
  const { channels, closed } = open();
  assert.equal(await channels.receive("request", ID, 1, Uint8Array.of(9, 0, 0, 0, 1)), "lost");
  assert.equal(closed(), 1);
});

test("the channel ends with its request, the page's connection, or a page that reads nothing", async () => {
  const withRequest = open();
  withRequest.channels.closeRequest("another");
  assert.equal(withRequest.closed(), 0);
  withRequest.channels.closeRequest("request");
  assert.equal(withRequest.closed(), 1);

  const page = new AbortController();
  const left = open({ signal: page.signal });
  page.abort();
  assert.equal(left.closed(), 1);

  const cancelled = open();
  await cancelled.stream.cancel();
  assert.equal(cancelled.closed(), 1);

  const stuck = open();
  const message = new Uint8Array(WEB_CARD_CHANNEL_MAX_MESSAGE);
  let sent = 0;
  while (stuck.connection.send(message)) sent += 1;
  assert.ok(sent >= 7 && sent <= 9, `${sent} MiB waited`);
  assert.equal(stuck.closed(), 1);
});

test("an extension's error is reported and leaves the channel open", async () => {
  const { channels, errors } = open({ connect: () => ({ onMessage: () => { throw new Error("no such thing"); } }) });
  assert.equal(await channels.receive("request", ID, 1, encodeChannelMessages([text("a")])), "taken");
  assert.deepEqual(errors, [["request", "no such thing"]]);
  assert.equal(await channels.receive("request", ID, 2, encodeChannelMessages([text("b")])), "taken");
});

test("an extension that closes at a message hears none of those after it", async () => {
  const heard = [];
  const { channels } = open({ connect: (connection) => ({
    onMessage: (message) => { heard.push(words(message)); connection.close(); },
    onClose: () => heard.push("closed"),
  }) });
  await channels.receive("request", ID, 1, encodeChannelMessages([text("a"), text("b")]));
  assert.deepEqual(heard, ["a", "closed"]);
});

test("an extension that fails to take the channel leaves none open", async () => {
  const { channels, errors, stream } = open({ connect: () => { throw new Error("no camera"); } });
  assert.equal(stream, null);
  assert.deepEqual(errors, [["request", "no camera"]]);
  assert.equal(await channels.receive("request", ID, 1, encodeChannelMessages([text("a")])), "gone");
});
