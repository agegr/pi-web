import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { NextRequest } = await jiti.import("next/server");
const { GET } = await jiti.import("./route.ts");
const { POST } = await jiti.import("@/app/api/streams/route.ts");
const { createWebPushNotifier } = await jiti.import("@/lib/web-push.ts");
const { publishPush } = await jiti.import("@/lib/push-feed.ts");
const { listPageStreams } = await jiti.import("@/lib/page-stream-registry.ts");

const sent = [];
const notifier = createWebPushNotifier({
  send: async (_subscription, payload) => { sent.push(payload); },
  loadState: () => null,
  saveState: () => {},
  generateVapidKeys: () => ({ publicKey: "a", privateKey: "b" }),
  publish: publishPush,
});

function listen(response) {
  const read = { text: "", events: () => [...read.text.matchAll(/data: (.*)\n\n/g)].map(([, data]) => JSON.parse(data)) };
  (async () => {
    try { for await (const chunk of response.body) read.text += Buffer.from(chunk).toString(); } catch { /* aborted */ }
  })();
  return read;
}
const open = (query = "") => {
  const connection = new AbortController();
  const url = `http://127.0.0.1:30141/api/push/events?holder=page-1${query}`;
  return GET(new Request(url, { signal: connection.signal })).then((response) => Object.assign(listen(response), { close: () => connection.abort() }));
};
async function until(done) {
  const start = Date.now();
  while (!done()) {
    assert.ok(Date.now() - start < 5_000, "timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("an open page gets every session's notifications in its language, with no subscription on record", async () => {
  const connection = new AbortController();
  const read = listen(await GET(new Request("http://127.0.0.1/api/push/events?holder=page-1&locale=zh-CN", { signal: connection.signal })));
  await until(() => read.events().length === 1);
  assert.deepEqual(Object.keys(read.events()[0]), ["at"]);
  assert.deepEqual(listPageStreams().map(({ kind, holder }) => [kind, holder]), [["notifications", "page-1"]]);

  await notifier.notifySessionComplete("b", "Session B");
  await notifier.notifySessionWaiting("c", undefined, "ask-1", "Delete it?");
  await until(() => read.events().length === 3);
  const [ready, done, waiting] = read.events();
  assert.ok(ready.at < done.at && done.at < waiting.at);
  assert.deepEqual(done, { at: done.at, kind: "turnComplete", title: "Session B", body: "任务已完成。", url: "/?session=b", tag: "pi-session-complete:b" });
  assert.equal(waiting.kind, "needsInput");
  assert.equal(waiting.body, "Delete it?");
  assert.equal(waiting.renotify, false);
  assert.deepEqual(sent, []);

  connection.abort();
  await until(() => listPageStreams().length === 0);
});

test("a page back after a drop gets what it missed, once; a new page gets nothing old", async () => {
  const first = await open();
  await until(() => first.events().length === 1);
  const [{ at }] = first.events();
  first.close();
  await notifier.notifySessionComplete("d", "Session D", true);

  const back = await open(`&after=${at}`);
  await until(() => back.events().length === 1);
  const [missed] = back.events();
  assert.equal(missed.title, "Session D");
  back.close();

  const again = await open(`&after=${missed.at}`);
  const fresh = await open();
  await until(() => again.events().length === 1 && fresh.events().length === 1);
  assert.deepEqual(again.events(), [{ at: missed.at }]);
  assert.deepEqual(fresh.events(), [{ at: missed.at }]);
  again.close();
  fresh.close();
});

test("the browser's shared connection carries it", async () => {
  const connection = new AbortController();
  const read = listen(await POST(new NextRequest(`http://127.0.0.1:30141/api/streams?id=${"7".repeat(32)}`, {
    method: "POST",
    body: JSON.stringify({ open: [{ channel: 1, url: "/api/push/events?holder=page-1&locale=en" }] }),
    headers: { "Content-Type": "application/json" },
    signal: connection.signal,
  })));
  await until(() => /c:1\ndata: \{"at":\d+\}/.test(read.text));
  await notifier.notifySessionComplete("e", "Session E");
  await until(() => /c:1\ndata: \{"at":\d+,"kind":"turnComplete","title":"Session E"/.test(read.text));
  connection.abort();
});
