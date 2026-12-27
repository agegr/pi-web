import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET } = await jiti.import("./route.ts");
const { rememberWebCards } = await jiti.import("../../../lib/web-plugins.ts");

function definition() {
  return {
    type: "ext.ask_user.summary",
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

function installLiveSession(t, sessionId, wrapper) {
  const previous = globalThis.__piSessions;
  const registry = previous instanceof Map ? previous : new Map();
  const had = registry.has(sessionId);
  const old = registry.get(sessionId);
  registry.set(sessionId, wrapper);
  globalThis.__piSessions = registry;
  t.after(() => {
    if (had) registry.set(sessionId, old);
    else registry.delete(sessionId);
    if (previous === undefined) delete globalThis.__piSessions;
    else globalThis.__piSessions = previous;
  });
}

test("responses=1 never falls back to recalled cwd cards", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pi-web-plugins-responses-route-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = path.join(dir, "card.js");
  await writeFile(entry, "export default function card() {}\n");
  await writeFile(`${entry}.responses.json`, JSON.stringify([definition()]));
  rememberWebCards(dir, new Map([["ask_user", { tool: "ask_user", root: dir, entry }]]));
  t.after(() => rememberWebCards(dir, new Map()));

  for (const url of [
    `http://localhost:30141/api/web-plugins?cwd=${encodeURIComponent(dir)}&responses=1`,
    `http://localhost:30141/api/web-plugins?session=missing&cwd=${encodeURIComponent(dir)}&responses=1`,
  ]) {
    const response = await GET(new Request(url));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { responses: [] });
  }

  // The existing cards listing stays untouched when responses is not 1.
  const cards = await GET(new Request(`http://localhost:30141/api/web-plugins?cwd=${encodeURIComponent(dir)}`));
  assert.deepEqual(await cards.json(), { cards: ["ask_user"] });
});

test("a live session answers after its session_start binding has run", async (t) => {
  const extensions = [definition()];
  const order = [];
  let bound = false;
  installLiveSession(t, "live-responses", {
    isAlive: () => true,
    async waitForStateRead() {
      order.push("wait");
      await Promise.resolve();
      bound = true;
    },
    ui: {
      getResponseExtensions() {
        order.push("read");
        return bound ? extensions : [];
      },
    },
  });
  const response = await GET(new Request("http://localhost:30141/api/web-plugins?session=live-responses&responses=1"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { responses: extensions });
  assert.deepEqual(order, ["wait", "read"]);
});

test("a binding error does not break the responses branch", async (t) => {
  const extensions = [definition()];
  installLiveSession(t, "broken-binding", {
    isAlive: () => true,
    async waitForStateRead() {
      throw new Error("extension binding failed");
    },
    ui: { getResponseExtensions: () => extensions },
  });
  const response = await GET(new Request("http://localhost:30141/api/web-plugins?session=broken-binding&responses=1"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { responses: extensions });
});

test("a closing or missing live session answers empty", async (t) => {
  installLiveSession(t, "closing-responses", {
    isAlive: () => false,
    async waitForStateRead() {},
    ui: { getResponseExtensions: () => [definition()] },
  });
  const response = await GET(new Request("http://localhost:30141/api/web-plugins?session=closing-responses&responses=1"));
  assert.deepEqual(await response.json(), { responses: [] });
});
