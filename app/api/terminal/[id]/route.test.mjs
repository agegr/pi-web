import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const { POST, DELETE } = await jiti.import("./route.ts");
const { TERMINAL_INPUT_GAP_MS, TERMINAL_REORDER_LIMIT } = await jiti.import("@/lib/terminal-input-order.ts");

const post = (id, body) => POST(new Request(`http://localhost/api/terminal/${id}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
}), { params: Promise.resolve({ id }) });

const del = (id) => DELETE(new Request(`http://localhost/api/terminal/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });

function fakeTerminal(id = "a".repeat(32)) {
  const written = [];
  const resized = [];
  const record = {
    pty: {
      pid: 4242,
      write(data) { written.push(data); },
      resize(cols, rows) { resized.push([cols, rows]); },
      kill() { record.exited = true; },
    },
    cwd: process.cwd(),
    listeners: new Set(),
    backlog: "",
    offset: 0,
    exited: false,
    exitCode: null,
    cleanupTimer: null,
    cleanupAt: null,
    inputWriters: new Map(),
  };
  globalThis.__piWebTerminals = new Map([[id, record]]);
  return { id, record, written, resized };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("out-of-order input POSTs are applied to the PTY in seq order", async () => {
  const { id, written } = fakeTerminal();
  const writerId = "writer-1";
  const second = post(id, { type: "input", writerId, seq: 2, data: "b" });
  const first = post(id, { type: "input", writerId, seq: 1, data: "a" });
  assert.deepEqual(await (await first).json(), { success: true });
  assert.deepEqual(await (await second).json(), { success: true });
  assert.deepEqual(written, ["a", "b"]);
  await del(id);
});

test("a missing seq times out and poisons buffered input, including a late arrival", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { id, written } = fakeTerminal();
  const writerId = "writer-gap";
  let settled = false;
  const held = post(id, { type: "input", writerId, seq: 2, data: "b" }).then((response) => {
    settled = true;
    return response;
  });
  await settle();
  assert.deepEqual(written, [], "seq 2 waits for seq 1");
  t.mock.timers.tick(TERMINAL_INPUT_GAP_MS - 1);
  await settle();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  const response = await held;
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "Terminal input stream broken; reconnect to continue typing" });
  const late = await post(id, { type: "input", writerId, seq: 1, data: "a" });
  assert.equal(late.status, 409, "the missing seq is refused after poisoning");
  const next = await post(id, { type: "input", writerId, seq: 3, data: "c" });
  assert.equal(next.status, 409);
  assert.deepEqual(written, [], "nothing after the gap reached the PTY");
  await del(id);
});

test("an overflowing reorder buffer poisons the writer without writing out of order", async () => {
  const { id, written } = fakeTerminal();
  const writerId = "writer-overflow";
  const held = [];
  for (let seq = 2; seq <= TERMINAL_REORDER_LIMIT + 2; seq += 1) {
    held.push(post(id, { type: "input", writerId, seq, data: String(seq) }));
  }
  const overflow = await held.at(-1);
  assert.equal(overflow.status, 409);
  for (const pending of held.slice(0, -1)) {
    assert.equal((await pending).status, 409);
  }
  assert.deepEqual(written, []);
  await del(id);
});

test("closing a terminal releases held input requests", async () => {
  const { id, written } = fakeTerminal();
  const held = post(id, { type: "input", writerId: "writer-kill", seq: 2, data: "b" });
  await settle();
  const response = await del(id);
  assert.equal(response.status, 200);
  assert.equal((await held).status, 404);
  assert.deepEqual(written, []);
});

test("input without a writerId or seq keeps writing immediately, and resize bypasses the buffer", async () => {
  const { id, written, resized } = fakeTerminal();
  const held = post(id, { type: "input", writerId: "writer-legacy", seq: 4, data: "held" });
  await settle();
  assert.deepEqual(await (await post(id, { type: "input", data: "legacy" })).json(), { success: true });
  assert.deepEqual(await (await post(id, { type: "resize", cols: 100, rows: 30 })).json(), { success: true });
  assert.deepEqual(written, ["legacy"]);
  assert.deepEqual(resized, [[100, 30]]);
  assert.equal((await post(id, { type: "input", writerId: "writer-legacy", seq: 0, data: "bad" })).status, 400);
  assert.equal((await post(id, { type: "input", writerId: "x".repeat(65), seq: 1, data: "bad" })).status, 400);
  await del(id);
  assert.equal((await held).status, 404);
});
