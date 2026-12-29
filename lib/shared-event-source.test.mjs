import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

// The page's end of the shared connection with the real worker behind it: a shared worker is a
// module with `onconnect`, reached over a MessagePort. Each test loads its own copies.
const settle = async (count = 40) => { for (let i = 0; i < count; i++) await new Promise((resolve) => setImmediate(resolve)); };

// The page's and the worker's timers run as long as they do: they must not hold the test process.
const { setInterval: startInterval } = globalThis;
globalThis.setInterval = (...args) => startInterval(...args).unref();

class FakeEventSource extends EventTarget {
  static made = [];
  readyState = 0;
  constructor(url) { super(); this.url = url; FakeEventSource.made.push(this); }
  close() { this.readyState = 2; }
}

/** `answers`: what `/api/streams` streams for a url; a function gets the writer. */
async function setup(t, { worker = "works" } = {}) {
  const saved = Object.fromEntries(["window", "self", "fetch", "EventSource", "SharedWorker"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const define = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const ports = [];
  t.after(() => {
    for (const port of ports) port.close();
    for (const [key, descriptor] of Object.entries(saved)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
  });
  FakeEventSource.made = [];
  const page = new EventTarget();
  const server = { requests: [], write: null, status: {} };
  define("window", page);
  define("self", {});
  define("EventSource", FakeEventSource);
  define("fetch", async (url, { method, body, signal }) => {
    const changes = JSON.parse(body);
    server.requests.push({ method, ...changes });
    if (server.status[method]) return new Response(null, { status: server.status[method] });
    if (method === "PATCH") {
      server.write(":\n\n");
      return new Response(null, { status: 204 });
    }
    return new Response(new ReadableStream({
      start(controller) {
        server.write = (text) => controller.enqueue(new TextEncoder().encode(text));
        server.break = () => controller.error(new Error("server gone"));
        signal.addEventListener("abort", () => { try { controller.error(signal.reason); } catch {} });
      },
    }));
  });
  const load = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
  if (worker !== "missing") {
    let connect = null;
    define("SharedWorker", class {
      constructor(url, options) {
        assert.match(String(url), /stream-hub-worker/);
        assert.equal(options.name, "pi-web-streams");
        if (worker === "throws") throw new Error("not allowed");
        const { port1, port2 } = new MessageChannel();
        ports.push(port1, port2);
        this.port = port1;
        if (worker === "silent") return;
        connect ??= load.import("./stream-hub-worker.ts").then(() => globalThis.self.onconnect);
        void connect.then((onconnect) => onconnect({ ports: [port2] }));
      }
    });
  }
  const pageEnd = await load.import("./shared-event-source.ts");
  return { ...pageEnd, server, page, ports };
}

function watch(source, types = ["open", "message", "change", "error"]) {
  const heard = [];
  for (const type of types) source.addEventListener(type, (event) => heard.push(event.data === undefined ? type : `${type}:${event.data}`));
  return heard;
}

test("sources of one page share a request, and each hears its own events", async (t) => {
  const { openEventStream, eventStreamsAreShared, server } = await setup(t);
  const [a, b] = [openEventStream("/a"), openEventStream("/b")];
  const [heardA, heardB] = [watch(a), watch(b)];
  let property = null;
  a.onmessage = (event) => { property = event.data; };
  await settle();
  await settle();
  assert.equal(eventStreamsAreShared(), true);
  const urls = server.requests.flatMap((request) => request.open.map((entry) => entry.url));
  assert.deepEqual(urls, ["/a", "/b"]);
  assert.equal(server.requests.filter((request) => request.method === "POST").length, 1);
  assert.equal(a.readyState, 0);
  server.write("c:1\nx:open\n\nc:2\nx:open\n\nc:1\ndata: one\n\nc:2\nevent: change\ndata: two\n\n");
  await settle();
  assert.deepEqual([heardA, heardB], [["open", "message:one"], ["open", "change:two"]]);
  assert.equal(property, "one");
  assert.deepEqual([a.readyState, b.readyState], [1, 1]);
  assert.equal(FakeEventSource.made.length, 0);

  a.close();
  assert.equal(a.readyState, 2);
  await new Promise((resolve) => setTimeout(resolve, 250));
  await settle();
  assert.deepEqual(server.requests.at(-1).close, [1]);
  server.write("c:1\ndata: late\n\n");
  await settle();
  assert.equal(heardA.length, 2);
  b.close();
});

test("a lost connection closes every source with an error, and opening again works", async (t) => {
  const { openEventStream, server } = await setup(t);
  const a = openEventStream("/a");
  const heard = watch(a);
  let states = null;
  a.onerror = () => { states = a.readyState; };
  await settle();
  server.write("c:1\nx:open\n\n");
  await settle();
  server.break();
  await settle();
  assert.deepEqual(heard, ["open", "error"]);
  assert.equal(states, 2, "closed: the owner opens another");
  const again = openEventStream("/a");
  const heardAgain = watch(again);
  await settle();
  server.write("c:2\nx:open\n\n");
  await settle();
  assert.deepEqual(heardAgain, ["open"]);
  again.close();
});

test("a page that goes away lets go of its streams, and one that comes back is told", async (t) => {
  const { openEventStream, server, page } = await setup(t);
  const a = openEventStream("/a");
  const heard = watch(a);
  await settle();
  server.write("c:1\nx:open\n\n");
  await settle();
  page.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 250));
  await settle();
  assert.deepEqual(server.requests.at(-1).close, [1]);
  page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  assert.deepEqual(heard, ["open", "error"]);
  const again = openEventStream("/a");
  const heardAgain = watch(again);
  await settle();
  server.write("c:2\nx:open\n\n");
  await settle();
  assert.deepEqual(heardAgain, ["open"]);
  again.close();
});

test("a silent page stops its timer and can open streams again when it wakes", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"] });
  const { server } = await setup(t);
  const start = t.mock.method(globalThis, "setInterval");
  const stop = t.mock.method(globalThis, "clearInterval");
  const { port } = new SharedWorker("stream-hub-worker", { name: "pi-web-streams" });
  const closed = [];
  port.onmessage = ({ data }) => { if (data.kind === "close") closed.push(data.stream); };
  for (const stream of [1, 2]) {
    port.postMessage({ open: stream, url: "/a" });
    await settle();
    // The server keeps sending heartbeats. It is the page that went quiet, without a bye.
    for (let i = 0; i < 8; i++) {
      t.mock.timers.tick(30_000);
      server.write(":\n\n");
      await settle();
    }
    assert.equal(closed.at(-1), stream);
    const timer = start.mock.calls.findLast((call) => call.arguments[1] === 30_000);
    assert.ok(stop.mock.calls.some((call) => call.arguments[0] === timer.result), "no timer left on a silent port");
  }
});

test("a worker that dies under its pages is noticed, and the next stream starts another", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { openEventStream, server, ports } = await setup(t);
  const a = openEventStream("/a");
  const heard = watch(a);
  await settle();
  server.write("c:1\nx:open\n\n");
  await settle();
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(30_000); await settle(); }
  assert.deepEqual(heard, ["open"], "one that answers is left alone");
  ports[1].onmessage = null;
  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(heard, ["open"]);
  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(heard, ["open", "error"]);
  assert.equal(a.readyState, 2);
  openEventStream("/a").close();
  assert.equal(ports.length, 4, "a new worker port");
});

test("a stream opened as the page comes back, before this one hears of it, stays", async (t) => {
  const { openEventStream, server, page } = await setup(t);
  // As lib/terminal-stream.ts: its listener was there first.
  let reopened = null;
  page.addEventListener("pageshow", () => { reopened = openEventStream("/terminal"); });
  const a = openEventStream("/a");
  const heard = watch(a);
  await settle();
  page.dispatchEvent(new Event("pagehide"));
  await settle();
  page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  await settle();
  assert.deepEqual(heard, ["error"]);
  assert.equal(reopened.readyState, 0);
  const heardAgain = watch(reopened);
  server.write("c:2\nx:open\n\n");
  await settle();
  assert.deepEqual(heardAgain, ["open"]);
  reopened.close();
});

for (const [method, status] of [["POST", 404], ["POST", 403], ["PATCH", 405]]) {
  test(`${method} refused with ${status}: the streams end, and the next ones are the browser's own for a minute`, async (t) => {
    const { openEventStream, eventStreamsAreShared, server } = await setup(t);
    server.status[method] = status;
    const a = openEventStream("/a");
    const heard = watch(a);
    await settle();
    await settle();
    if (method === "PATCH") {
      assert.deepEqual(heard, []);
      openEventStream("/b");
      await settle();
    }
    assert.deepEqual(heard, ["error"]);
    assert.equal(eventStreamsAreShared(), false);
    openEventStream("/a");
    assert.deepEqual(FakeEventSource.made.map((source) => source.url), ["/a"]);
    server.status = {};
    const now = Date.now();
    t.mock.method(Date, "now", () => now + 61_000);
    const later = openEventStream("/c");
    await settle();
    await settle();
    assert.equal(FakeEventSource.made.length, 1, "asked again");
    assert.equal(eventStreamsAreShared(), true);
    later.close();
  });
}

for (const [method, status] of [["POST", 401], ["POST", 502], ["PATCH", 404]]) {
  test(`${method} answered ${status}: it passes, so the streams stay shared`, async (t) => {
    const { openEventStream, server } = await setup(t);
    server.status[method] = status;
    const a = openEventStream("/a");
    const heard = watch(a);
    await settle();
    await settle();
    if (method === "PATCH") {
      openEventStream("/b");
      await settle();
    }
    assert.deepEqual(heard, ["error"]);
    server.status = {};
    const again = openEventStream("/a");
    await settle();
    assert.equal(FakeEventSource.made.length, 0);
    again.close();
  });
}

test("a page that reads what comes keeps its streams, one that stops loses them at 16 Mi characters", async (t) => {
  const { openEventStream, server } = await setup(t);
  const a = openEventStream("/a");
  const heard = [];
  a.onmessage = (event) => heard.push(event.data.length);
  let closed = false;
  a.onerror = () => { closed = true; };
  await settle();
  const block = `c:1\ndata: ${"x".repeat(1024 * 1024)}\n\n`;
  for (let i = 0; i < 24; i++) {
    server.write(block);
    await settle(10);
  }
  assert.equal(heard.length, 24);
  assert.equal(closed, false);

  // The worker without a page that reads: its port's messages are never taken.
  const { port1, port2 } = new MessageChannel();
  globalThis.self.onconnect({ ports: [port2] });
  port1.postMessage({ open: 1, url: "/frozen" });
  t.after(() => { port1.close(); port2.close(); });
  await settle();
  const before = server.requests.length;
  for (let i = 0; i < 18; i++) {
    server.write(block.replace("c:1", "c:2"));
    await settle(10);
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  await settle();
  assert.deepEqual(server.requests.slice(before).flatMap((request) => request.close), [2]);
  assert.equal(closed, false, "the other page's stream goes on");
  a.close();
});

for (const worker of ["missing", "throws", "silent"]) {
  test(`shared worker ${worker}: every source is the browser's own`, async (t) => {
    if (worker === "silent") t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const { openEventStream, eventStreamsAreShared } = await setup(t, { worker });
    const a = openEventStream("/a");
    const heard = watch(a);
    if (worker === "silent") {
      assert.equal(FakeEventSource.made.length, 0);
      t.mock.timers.tick(5_000);
    }
    assert.deepEqual(FakeEventSource.made.map((source) => source.url), ["/a"]);
    const [own] = FakeEventSource.made;
    own.readyState = 1;
    own.dispatchEvent(new Event("open"));
    own.dispatchEvent(new MessageEvent("change", { data: "x" }));
    assert.equal(a.readyState, 1);
    own.readyState = 0;
    own.dispatchEvent(new Event("error"));
    assert.equal(a.readyState, 0, "it reconnects by itself");
    assert.deepEqual(heard, ["open", "change:x", "error"]);
    a.close();
    assert.equal(own.readyState, 2);
    assert.equal(eventStreamsAreShared(), false);
    openEventStream("/b");
    assert.deepEqual(FakeEventSource.made.map((source) => source.url), ["/a", "/b"]);
  });
}
