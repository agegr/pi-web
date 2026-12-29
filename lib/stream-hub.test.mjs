import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

// A browser's one connection for its event streams, both ends: the server's hub, and the
// connection the shared worker holds, joined by a fetch that calls the hub as the route does.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { closeAllStreamHubs, getStreamHub, openStreamHub } = await jiti.import("./stream-hub.ts");
const { SseBlockReader, StreamHubConnection } = await jiti.import("./stream-hub-connection.ts");
const { parseStreamHubChanges } = await jiti.import("./stream-hub-wire.ts");

const ID = "0123456789abcdef0123456789abcdef";
const turns = async (count = 20) => { for (let i = 0; i < count; i++) await new Promise((resolve) => setImmediate(resolve)); };

/** A route's SSE response the test writes by hand. */
function route(options) {
  const made = { aborted: false, cancelled: false };
  made.respond = async (signal) => {
    signal.addEventListener("abort", () => { made.aborted = true; });
    return new Response(new ReadableStream({
      start(controller) { made.controller = controller; },
      cancel() { made.cancelled = true; },
    }, options), { headers: { "Content-Type": "text/event-stream" } });
  };
  made.write = (text) => made.controller.enqueue(new TextEncoder().encode(text));
  return made;
}

/** Everything the stream delivers, as text. */
function drain(stream) {
  const read = { text: "", done: false, error: null };
  const decoder = new TextDecoder();
  (async () => {
    try {
      for await (const chunk of stream) read.text += decoder.decode(chunk, { stream: true });
      read.done = true;
    } catch (error) { read.error = error; }
  })();
  return read;
}

test("each stream's blocks come with its channel in front, and closing one ends only its route", async () => {
  const connection = new AbortController();
  const hub = openStreamHub(ID, connection.signal);
  const [a, b] = [route(), route()];
  const read = drain(hub.stream);
  void hub.open(1, a.respond);
  void hub.open(2, b.respond);
  await turns();
  a.write('data: {"n":1}\n\n');
  b.write("event: change\ndata: {}\n\n");
  await turns();
  assert.match(read.text, /c:1\nx:open\n\n/);
  assert.match(read.text, /c:1\ndata: \{"n":1\}\n\n/);
  assert.match(read.text, /c:2\nevent: change\ndata: \{\}\n\n/);

  hub.close(1);
  await turns();
  assert.equal(a.aborted, true);
  assert.equal(b.aborted, false);
  assert.equal(openStreamHub(ID, new AbortController().signal), null, "an id names one connection");

  connection.abort();
  await turns();
  assert.equal(b.aborted, true);
  assert.equal(read.done, true);
  assert.equal(getStreamHub(ID), undefined);
});

test("a stream that ends, fails or is refused closes its channel only", async () => {
  const connection = new AbortController();
  const hub = openStreamHub(ID, connection.signal);
  const read = drain(hub.stream);
  const [ends, fails] = [route(), route()];
  void hub.open(1, ends.respond);
  void hub.open(2, fails.respond);
  void hub.open(3, async () => new Response("Session not found", { status: 404 }));
  void hub.open(4, async () => { throw new Error("route failed"); });
  await turns();
  ends.controller.close();
  fails.controller.error(new Error("backlog"));
  await turns();
  for (const channel of [1, 2, 3, 4]) assert.match(read.text, new RegExp(`c:${channel}\nx:close\n\n`));
  assert.equal(read.done, false);
  connection.abort();
});

test("a client that stops reading leaves the backlog in each route's own queue", async () => {
  const connection = new AbortController();
  const hub = openStreamHub(ID, connection.signal);
  const slow = route({ highWaterMark: 1024, size: (chunk) => chunk.byteLength });
  void hub.open(1, slow.respond);
  await turns();
  for (let i = 0; i < 40; i++) {
    slow.write(`data: ${"x".repeat(8 * 1024)}\n\n`);
    await turns(3);
  }
  assert.ok(slow.controller.desiredSize < -100 * 1024, "the route sees that its client is behind");
  const read = drain(hub.stream);
  await turns(200);
  assert.equal(read.text.match(/data: x+\n\n/g).length, 40, "nothing is lost once it reads again");
  connection.abort();
});

test("a server that stops breaks the connection off", async () => {
  const hub = openStreamHub(ID, new AbortController().signal);
  const read = drain(hub.stream);
  const one = route();
  void hub.open(1, one.respond);
  await turns();
  closeAllStreamHubs();
  await turns();
  assert.ok(read.error, "an error, not an end: Next would wait for a closed one");
  assert.equal(one.aborted, true);
});

test("changes are read as sent, and anything else is refused", () => {
  assert.deepEqual(parseStreamHubChanges({ open: [{ channel: 1, url: "/a" }], close: [2] }), { open: [{ channel: 1, url: "/a" }], close: [2] });
  assert.deepEqual(parseStreamHubChanges({}), { open: [], close: [] });
  for (const wrong of [null, "x", { open: [{ channel: "1", url: "/a" }] }, { open: [null] }, { close: ["1"] }, { open: {} }]) {
    assert.equal(parseStreamHubChanges(wrong), null, JSON.stringify(wrong));
  }
});

test("blocks come out whole however the text is cut", () => {
  const text = `:\n\nc:1\ndata: ${"é".repeat(50)}\n\nc:2\nevent: ping\ndata: {}\n\n`;
  for (const size of [1, 2, 3, 7, 500]) {
    const blocks = [];
    const reader = new SseBlockReader((block) => blocks.push(block));
    for (let at = 0; at < text.length; at += size) reader.push(text.slice(at, at + size));
    assert.deepEqual(blocks, [":", `c:1\ndata: ${"é".repeat(50)}`, "c:2\nevent: ping\ndata: {}"], `cut by ${size}`);
  }
});

/** The browser's end joined to real hubs; `routes` answers a url. */
function browser(t, routes) {
  const state = { requests: [], online: true, connections: [] };
  const original = globalThis.fetch;
  globalThis.fetch = async (url, { method, body, signal }) => {
    const id = new URL(url, "http://x").searchParams.get("id");
    const changes = JSON.parse(body);
    state.requests.push({ method, ...changes });
    if (!state.online) throw new TypeError("Failed to fetch");
    const open = (hub) => { for (const { channel, url: path } of changes.open ?? []) void hub.open(channel, routes[path].respond); };
    if (method === "POST") {
      const hub = openStreamHub(id, signal);
      state.connections.push(hub);
      open(hub);
      return new Response(hub.stream);
    }
    const hub = getStreamHub(id);
    if (!hub) return new Response(null, { status: 404 });
    for (const channel of changes.close ?? []) hub.close(channel);
    open(hub);
    if (!state.mute) hub.heard();
    return new Response(null, { status: 204 });
  };
  t.after(() => { globalThis.fetch = original; closeAllStreamHubs(); });
  return state;
}

function listen(connection, url) {
  const heard = [];
  return { heard, close: connection.open(url, (message) => heard.push(message)), kinds: () => heard.map((message) => message.kind) };
}

test("streams opened together take one request, later ones join the same connection", async (t) => {
  const routes = { "/a": route(), "/b": route(), "/c": route() };
  const state = browser(t, routes);
  const connection = new StreamHubConnection();
  const [a, b] = [listen(connection, "/a"), listen(connection, "/b")];
  await turns();
  const c = listen(connection, "/c");
  await turns();
  assert.deepEqual(state.requests.map(({ method, open }) => [method, open.map((entry) => entry.url)]), [["POST", ["/a", "/b"]], ["PATCH", ["/c"]]]);
  routes["/a"].write('data: {"type":"connected"}\n\n');
  routes["/c"].write("event: change\ndata: {}\n\n");
  await turns();
  assert.deepEqual(a.heard, [{ kind: "open" }, { kind: "message", type: "message", data: '{"type":"connected"}' }]);
  assert.deepEqual(b.kinds(), ["open"]);
  assert.deepEqual(c.heard.at(-1), { kind: "message", type: "change", data: "{}" });

  a.close();
  await new Promise((resolve) => setTimeout(resolve, 250));
  await turns();
  assert.deepEqual(state.requests.at(-1).close, [1]);
  assert.equal(routes["/a"].aborted, true);
  assert.equal(routes["/b"].aborted, false);
  for (const stream of [b, c]) stream.close();
});

test("a connection that breaks closes every stream, and the next one opens a new connection", async (t) => {
  const routes = { "/a": route(), "/b": route() };
  const state = browser(t, routes);
  const connection = new StreamHubConnection();
  const [a, b] = [listen(connection, "/a"), listen(connection, "/b")];
  await turns();
  closeAllStreamHubs();
  await turns();
  assert.deepEqual([a.kinds(), b.kinds()], [["open", "close"], ["open", "close"]]);

  state.online = false;
  const refused = listen(connection, "/a");
  await turns();
  assert.deepEqual(refused.kinds(), ["close"], "no server: said, not retried here");

  state.online = true;
  const again = listen(connection, "/a");
  await turns();
  assert.deepEqual(again.kinds(), ["open"]);
  assert.equal(state.connections.length, 2);
  again.close();
});

test("a stream that ended by itself leaves the others, and closing it then sends nothing", async (t) => {
  const routes = { "/a": route(), "/b": route() };
  const state = browser(t, routes);
  const connection = new StreamHubConnection();
  const [a, b] = [listen(connection, "/a"), listen(connection, "/b")];
  await turns();
  routes["/a"].controller.close();
  await turns();
  assert.deepEqual(a.kinds(), ["open", "close"]);
  a.close();
  await new Promise((resolve) => setTimeout(resolve, 250));
  await turns();
  assert.equal(state.requests.length, 1);
  assert.deepEqual(b.kinds(), ["open"]);
  b.close();
});

test("silence ends a connection: after 37.5 s, and 5 s after a change nothing answered", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const routes = { "/a": route(), "/b": route() };
  const state = browser(t, routes);
  const connection = new StreamHubConnection();
  const a = listen(connection, "/a");
  await turns();
  for (let s = 0; s < 120; s += 5) { t.mock.timers.tick(5_000); await turns(3); }
  assert.deepEqual(a.kinds(), ["open"], "the server's heartbeats count as life");

  state.mute = true;
  const hub = state.connections[0];
  hub.heard = () => {};
  t.mock.timers.tick(1);
  const real = routes["/b"].respond;
  routes["/b"].respond = () => new Promise(() => {});
  const b = listen(connection, "/b");
  await turns();
  t.mock.timers.tick(5_001);
  await turns();
  assert.deepEqual([a.kinds().at(-1), b.kinds().at(-1)], ["close", "close"], "the change got its answer, the stream stayed mute");
  routes["/b"].respond = real;

  const c = listen(connection, "/a");
  await turns();
  state.connections[1].heard = () => {};
  for (let s = 0; s < 45; s += 5) { t.mock.timers.tick(5_000); await turns(3); }
  assert.deepEqual(c.kinds(), ["open", "close"]);
});

test("a change that waits in the browser is sent again, and the streams go on beside it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const { requests } = browser(t, { "/a": route(), "/b": route(), "/c": route() });
  const connection = new StreamHubConnection();
  const a = listen(connection, "/a");
  await turns();
  const real = globalThis.fetch;
  const waiting = [];
  // The browser's other connections are taken: the request leaves it only once one is free.
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    waiting.push(JSON.parse(init.body));
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
  });
  const b = listen(connection, "/b");
  const c = listen(connection, "/c");
  await turns();
  c.close();
  for (let s = 0; s < 20; s += 5) { t.mock.timers.tick(5_000); await turns(3); }
  assert.deepEqual(waiting.map(({ open, close }) => [open.map((entry) => entry.url), close]), [[["/b", "/c"], []], [["/b"], [3]]]);
  assert.deepEqual(a.kinds(), ["open"]);
  globalThis.fetch = real;
  for (let s = 0; s < 20; s += 5) { t.mock.timers.tick(5_000); await turns(3); }
  assert.deepEqual([a.kinds(), b.kinds(), c.kinds()], [["open"], ["open"], []]);
  assert.equal(requests.filter(({ method }) => method === "POST").length, 1, "one connection all along");
});

test("the connection outlasts its last stream for a moment, so a session switch keeps it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const routes = { "/a": route(), "/b": route() };
  const state = browser(t, routes);
  const connection = new StreamHubConnection();
  listen(connection, "/a").close();
  await turns();
  assert.equal(state.requests.length, 0, "opened and closed at once: nothing to ask");
  const a = listen(connection, "/a");
  await turns();
  a.close();
  await turns();
  const b = listen(connection, "/b");
  await turns();
  assert.deepEqual(state.requests.map(({ method, open, close }) => [method, open.length, close?.length ?? 0]), [["POST", 1, 0], ["PATCH", 1, 1]], "a switch is one request");
  b.close();
  await turns();
  t.mock.timers.tick(5_000);
  await turns();
  assert.equal(getStreamHub(ID), undefined);
  assert.equal(state.connections[0].stream.locked, true);
  assert.equal(routes["/b"].aborted, true);
  listen(connection, "/a").close();
});
