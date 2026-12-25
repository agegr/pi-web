import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { createTerminalStreamClient } = await jiti.import("./terminal-stream-client.ts");

class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.onmessage = null;
    this.onerror = null;
    this.closed = false;
  }
  emitMessage(payload) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
  emitError(closed = false) {
    this.readyState = closed ? 2 : 0;
    this.onerror?.();
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

function makeWindowTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

test("10 terminals share one EventSource, batch subscribes, resume after reconnect, and close when empty", async () => {
  const sources = [];
  const posts = [];
  let online = true;
  const win = makeWindowTarget();

  const client = createTerminalStreamClient({
    createEventSource: (url) => {
      const source = new FakeEventSource(url);
      sources.push(source);
      return source;
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      posts.push(body);
      return Response.json({ subscribed: (body.subscribe ?? []).map((item) => item.id), missing: [] });
    },
    getPageId: () => "page-1",
    isOnline: () => online,
    windowTarget: win,
  });

  const state = new Map();
  const detaches = [];
  for (let i = 0; i < 10; i += 1) {
    const id = `t${i}`;
    const entry = { attached: 0, offsets: [], errors: [], disconnects: 0, offset: undefined };
    state.set(id, entry);
    detaches.push(client.subscribe(id, {
      getAfter: () => entry.offset,
      onAttached: () => { entry.attached += 1; },
      onEvent: (event) => {
        if (event.type === "output") {
          entry.offset = event.offset;
          entry.offsets.push(event.offset);
        }
      },
      onError: (closed, msg) => { entry.errors.push({ closed, msg }); },
      onDisconnect: () => { entry.disconnects += 1; },
    }));
  }

  assert.equal(sources.length, 1, "all 10 terminals share one EventSource");
  assert.equal(sources[0].url, "/api/terminal/events?holder=page-1");

  // Server sends ready -> one microtask-batched POST subscribes all 10 terminals.
  sources[0].emitMessage({ type: "ready", stream: "stream-1" });
  await setImmediate();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].stream, "stream-1");
  assert.equal(posts[0].subscribe.length, 10);

  // Output arriving before/after POST calls onAttached exactly once and advances offset.
  sources[0].emitMessage({ type: "output", id: "t2", data: "abc", offset: 3, reset: true });
  assert.equal(state.get("t2").attached, 1);
  assert.deepEqual(state.get("t2").offsets, [3]);

  // Transient error + automatic browser reconnect re-subscribes with each terminal's offset.
  sources[0].emitError(false);
  assert.equal(state.get("t2").errors.length, 1);
  assert.equal(state.get("t2").errors[0].closed, false);
  sources[0].readyState = 1;
  sources[0].emitMessage({ type: "ready", stream: "stream-2" });
  await setImmediate();
  assert.equal(posts.length, 2);
  assert.equal(posts[1].stream, "stream-2");
  assert.deepEqual(posts[1].subscribe.find((item) => item.id === "t2"), { id: "t2", after: 3 });

  // Offline closes the shared EventSource; online opens a fresh one and re-attaches all.
  online = false;
  win.dispatch("offline");
  assert.equal(sources[0].closed, true);
  assert.equal(state.get("t2").disconnects, 1);

  online = true;
  win.dispatch("online");
  assert.equal(sources.length, 2);
  sources[1].emitMessage({ type: "ready", stream: "stream-3" });
  await setImmediate();
  assert.equal(posts.length, 3);
  assert.equal(posts[2].stream, "stream-3");

  // Detaching 9 terminals keeps the EventSource open and sends one batched unsubscribe.
  for (let i = 0; i < 9; i += 1) detaches[i]();
  await setImmediate();
  assert.equal(sources[1].closed, false);
  assert.equal(posts.length, 4);
  assert.equal(posts[3].unsubscribe.length, 9);

  // Detaching the last terminal immediately closes the EventSource and drops window listeners.
  detaches[9]();
  await setImmediate();
  assert.equal(sources[1].closed, true);
  assert.equal(posts.length, 4, "no extra POST needed when closing the EventSource");
  assert.equal(win.listenerCount("offline"), 0);
});

test("404 on subscribe reopens the shared stream and stale detach cannot remove a newer mount", async () => {
  const sources = [];
  let postCount = 0;
  const client = createTerminalStreamClient({
    createEventSource: (url) => {
      const source = new FakeEventSource(url);
      sources.push(source);
      return source;
    },
    fetchImpl: async (_url, init) => {
      postCount += 1;
      const body = JSON.parse(init.body);
      if (postCount === 1) return Response.json({ error: "Terminal stream not found" }, { status: 404 });
      return Response.json({ subscribed: (body.subscribe ?? []).map((item) => item.id), missing: [] });
    },
    getPageId: () => "page-2",
    isOnline: () => true,
    windowTarget: null,
  });

  const events = [];
  const detachFirst = client.subscribe("same-id", {
    getAfter: () => undefined,
    onAttached: () => events.push("first-attached"),
    onEvent: () => {},
    onError: () => {},
    onDisconnect: () => {},
  });
  const detachSecond = client.subscribe("same-id", {
    getAfter: () => undefined,
    onAttached: () => events.push("second-attached"),
    onEvent: () => {},
    onError: () => {},
    onDisconnect: () => {},
  });

  // Stale detach from mount 1 must not detach mount 2.
  detachFirst();
  assert.equal(client.debugState().subscribers, 1);

  sources[0].emitMessage({ type: "ready", stream: "stale-stream" });
  await setImmediate();
  // First POST got 404 -> client closed source 0 and opened source 1.
  assert.equal(sources.length, 2);
  assert.equal(sources[0].closed, true);

  sources[1].emitMessage({ type: "ready", stream: "fresh-stream" });
  await setImmediate();
  assert.deepEqual(events, ["second-attached"]);

  detachSecond();
  assert.equal(client.debugState().subscribers, 0);
  assert.equal(sources[1].closed, true);
});

test("TerminalPanel uses the shared terminal stream and detaches before sending DELETE", () => {
  const source = readFileSync(new URL("../components/TerminalPanel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /new EventSource\(/, "TerminalPanel must not open per-tab EventSources");
  assert.match(source, /terminalStreamClient\.subscribe\(/);
  // Closing effect detaches the stream before awaiting DELETE so close never deadlocks.
  assert.match(source, /if \(!tab\.closing\) return;[\s\S]*?detachRef\.current\?\.\(\);[\s\S]*?method: "DELETE"/);
});
