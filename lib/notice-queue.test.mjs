import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { MAX_NOTICES, noticeReducer } = await jiti.import("./notice-queue.ts");

const notice = (id) => ({ id, message: `notice ${id}`, type: "info" });
const ids = (list) => list.map((item) => item.id);
const empty = { visible: [], pending: [] };

test("notices show up to the limit; one more marks the oldest leaving and waits", () => {
  let state = empty;
  for (let i = 1; i <= MAX_NOTICES; i += 1) state = noticeReducer(state, { type: "add", notice: notice(String(i)) });
  assert.deepEqual(ids(state.visible), ["1", "2", "3", "4", "5"]);
  assert.ok(state.visible.every((item) => !item.exiting));

  state = noticeReducer(state, { type: "add", notice: notice("6") });
  assert.equal(state.visible[0].exiting, true, "the oldest leaves to make room");
  assert.deepEqual(ids(state.pending), ["6"]);

  // While one is leaving, another waits without marking a second one.
  state = noticeReducer(state, { type: "add", notice: notice("7") });
  assert.equal(state.visible.filter((item) => item.exiting).length, 1);
  assert.deepEqual(ids(state.pending), ["6", "7"]);

  // The leaving one is removed once its animation ends: the next waiting one shows, and with
  // more still waiting, the next oldest starts leaving.
  state = noticeReducer(state, { type: "remove", id: "1" });
  assert.deepEqual(ids(state.visible), ["2", "3", "4", "5", "6"]);
  assert.deepEqual(ids(state.pending), ["7"]);
  assert.equal(state.visible[0].exiting, true);
});

test("a notice added while another is leaving waits even below the limit", () => {
  let state = noticeReducer(empty, { type: "add", notice: notice("a") });
  state = noticeReducer(state, { type: "mark_oldest_exiting" });
  state = noticeReducer(state, { type: "add", notice: notice("b") });
  assert.deepEqual(ids(state.visible), ["a"]);
  assert.deepEqual(ids(state.pending), ["b"]);
  state = noticeReducer(state, { type: "remove", id: "a" });
  assert.deepEqual(ids(state.visible), ["b"]);
  assert.deepEqual(state.pending, []);
});

test("several closed in a row all leave, and what waited shows once they are gone", () => {
  let state = empty;
  for (const id of ["a", "b", "c"]) state = noticeReducer(state, { type: "add", notice: notice(id) });
  state = noticeReducer(state, { type: "dismiss", id: "b" });
  state = noticeReducer(state, { type: "dismiss", id: "c" });
  assert.deepEqual(state.visible.map((item) => Boolean(item.exiting)), [false, true, true]);
  assert.equal(noticeReducer(state, { type: "dismiss", id: "b" }), state, "a second click changes nothing");

  state = noticeReducer(state, { type: "add", notice: notice("d") });
  state = noticeReducer(state, { type: "remove", id: "b" });
  state = noticeReducer(state, { type: "remove", id: "c" });
  assert.deepEqual(ids(state.visible), ["a", "d"]);
  assert.ok(state.visible.every((item) => !item.exiting));
  assert.deepEqual(state.pending, []);
});
