import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false });
const { POST, DELETE } = await jiti.import("./route.ts");
const { TERMINAL_INPUT_GAP_MS } = await jiti.import("@/lib/terminal-input-order.ts");

const post = (id, body) => POST(new Request(`http://localhost/api/terminal/${id}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
}), { params: Promise.resolve({ id }) });

const del = (id) => DELETE(new Request(`http://localhost/api/terminal/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });

function fakeTerminal(t, write = () => {}) {
  const id = "a".repeat(32);
  const written = [];
  const resized = [];
  const record = {
    pty: {
      pid: 4242,
      write(data) { write(data); written.push(data); },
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
  };
  globalThis.__piWebTerminals = new Map([[id, record]]);
  t.after(() => del(id));
  return { id, record, written, resized };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

/** An answer as [status, body]. */
const read = async (response) => { const answer = await response; return [answer.status, await answer.json()]; };
const DONE = [200, { success: true }];
const LOST = [409, { error: "Some terminal input was lost on the way, so what followed it was not typed. Reconnect to continue." }];
const GONE = [404, { error: "Terminal not found" }];
/** Whether each request has its answer yet. */
const answered = async (...requests) => {
  const done = requests.map(() => false);
  requests.forEach((request, index) => void request.then(() => { done[index] = true; }));
  await settle();
  return done;
};

test("input that arrives early waits for the input before it", async (t) => {
  const { id, written } = fakeTerminal(t);
  const input = (seq, data) => post(id, { type: "input", writerId: "page", seq, data });
  const third = input(3, "c");
  const second = input(2, "b");
  assert.deepEqual(await answered(second, third), [false, false]);
  assert.deepEqual(written, []);
  assert.deepEqual(await read(input(1, "a")), DONE);
  assert.deepEqual(await read(second), DONE);
  assert.deepEqual(await read(third), DONE);
  assert.deepEqual(written, ["a", "b", "c"]);
});

test("another page's input does not wait, nor a size, nor input without a seq", async (t) => {
  const { id, written, resized } = fakeTerminal(t);
  const held = post(id, { type: "input", writerId: "page", seq: 2, data: "held" });
  assert.deepEqual(await read(post(id, { type: "input", writerId: "other", seq: 1, data: "other" })), DONE);
  assert.deepEqual(await read(post(id, { type: "input", data: "an older page" })), DONE);
  assert.deepEqual(await read(post(id, { type: "resize", cols: 100, rows: 30 })), DONE);
  assert.deepEqual(written, ["other", "an older page"]);
  assert.deepEqual(resized, [[100, 30]]);
  assert.deepEqual(await answered(held), [false]);
});

test("each missing input has its own time to arrive, and one that comes late is typed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { id, written } = fakeTerminal(t);
  const input = (seq) => post(id, { type: "input", writerId: "page", seq, data: String(seq) });
  const second = input(2);
  await settle();
  t.mock.timers.tick(TERMINAL_INPUT_GAP_MS - 1);
  const fourth = input(4);
  await settle();
  assert.deepEqual(await read(input(1)), DONE);
  assert.deepEqual(await read(second), DONE);
  t.mock.timers.tick(TERMINAL_INPUT_GAP_MS - 1);
  assert.deepEqual(await answered(fourth), [false]);
  assert.deepEqual(await read(input(3)), DONE);
  assert.deepEqual(await read(fourth), DONE);
  assert.deepEqual(written, ["1", "2", "3", "4"]);
});

test("input behind one that never comes is refused, and so is all that page sends later", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { id, written } = fakeTerminal(t);
  const input = (seq) => post(id, { type: "input", writerId: "page", seq, data: String(seq) });
  assert.deepEqual(await read(input(1)), DONE);
  const held = [input(3), input(4)];
  await settle();
  t.mock.timers.tick(TERMINAL_INPUT_GAP_MS);
  for (const request of held) assert.deepEqual(await read(request), LOST);
  assert.deepEqual(await read(input(2)), LOST, "the missing one, too late");
  assert.deepEqual(await read(input(5)), LOST);
  assert.deepEqual(written, ["1"]);
  assert.deepEqual(await read(post(id, { type: "input", writerId: "reconnected", seq: 1, data: "new" })), DONE);
  assert.deepEqual(written, ["1", "new"]);
});

test("a request the browser sends twice is typed once and answered twice", async (t) => {
  const { id, written } = fakeTerminal(t);
  const input = (seq) => post(id, { type: "input", writerId: "page", seq, data: String(seq) });
  const held = [input(2), input(2)];
  await settle();
  assert.deepEqual(await read(input(1)), DONE);
  assert.deepEqual(await read(input(1)), DONE);
  for (const request of held) assert.deepEqual(await read(request), DONE);
  assert.deepEqual(written, ["1", "2"]);
});

test("the PTY's own error is told, and nothing held behind that input is typed", async (t) => {
  const { id, written } = fakeTerminal(t, (data) => { if (data === "2") throw new Error("write EIO"); });
  const input = (seq) => post(id, { type: "input", writerId: "page", seq, data: String(seq) });
  const second = input(2);
  const third = input(3);
  await settle();
  assert.deepEqual(await read(input(1)), DONE);
  assert.deepEqual(await answered(third), [true], "at once, not when its time is up");
  assert.deepEqual(await read(second), [500, { error: "write EIO" }]);
  assert.deepEqual(await read(third), LOST);
  assert.deepEqual(written, ["1"]);
});

test("closing the terminal answers the input it holds", async (t) => {
  const { id, written } = fakeTerminal(t);
  const held = post(id, { type: "input", writerId: "page", seq: 2, data: "b" });
  await settle();
  await del(id);
  assert.deepEqual(await answered(held), [true], "at once, not when its time is up");
  assert.deepEqual(await read(held), GONE);
  assert.deepEqual(await read(post(id, { type: "input", writerId: "page", seq: 3, data: "c" })), GONE);
  assert.deepEqual(written, []);
});

test("a malformed writer id or seq is refused", async (t) => {
  const { id, written } = fakeTerminal(t);
  for (const fields of [{ seq: 1 }, { writerId: "page" }, { writerId: "page", seq: 0 }, { writerId: "page", seq: 1.5 }, { writerId: "page", seq: "1" }, { writerId: "x".repeat(65), seq: 1 }, { writerId: 1, seq: 1 }]) {
    assert.deepEqual(await read(post(id, { type: "input", data: "bad", ...fields })), [400, { error: "Invalid terminal command" }]);
  }
  assert.deepEqual(written, []);
});
