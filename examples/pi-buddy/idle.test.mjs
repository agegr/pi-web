import assert from "node:assert/strict";
import test from "node:test";
import { homeYaw, idleRoutine } from "./src/idle.js";

test("idle walks alternate, turn at the verge and keep the supporting foot planted", () => {
  const update = idleRoutine();
  let last;
  const visits = [];
  for (let frame = 0; frame < 30 * 55; frame++) {
    const pose = update(1 / 30, "idle", {}, false);
    assert.ok(pose.offset >= 0 && pose.offset <= 1.8);
    if (pose.bend && !last.bend) visits.push("grass");
    if (pose.watch && !last.watch) visits.push("tracks");
    if (last && pose.walk && last.walk && pose.lift * last.lift > 0) {
      const planted = pose.lift > 0 ? "left" : "right";
      const direction = Math.cos(pose.yaw);
      const movement = pose.offset - last.offset + direction * (pose[planted] - last[planted]);
      assert.ok(Math.abs(movement) < 1e-6);
    }
    last = { ...pose };
  }
  assert.deepEqual(visits, ["grass", "tracks", "grass"]);
});

test("a greeting pauses the stroll and a new run interrupts a crouch in place", () => {
  const update = idleRoutine();
  for (let i = 0; i < 200; i++) update(0.05, "idle", {}, false);
  const { offset, bend } = update(0, "idle", {}, false);
  assert.equal(bend, 1);
  for (let i = 0; i < 10; i++) {
    assert.equal(update(0.05, "idle", { pet: 1 }, false).offset, offset);
  }
  for (let i = 0; i < 10; i++) update(0.05, "idle", {}, false);
  assert.equal(update(0, "idle", {}, false).bend, 1);
  for (let i = 1; i < 10; i++) {
    const pose = update(0.086, "typing", { typing: i / 10 }, false);
    assert.equal(pose.offset, offset);
    if (i > 3) assert.equal(pose.bend, 0);
  }
  update(0.086, "typing", { typing: 1 }, false);
  const start = update(0.05, "idle", {}, false);
  assert.equal(start.offset, 0);
  assert.equal(start.yaw, homeYaw);
});

test("manual poses and reduced motion do not advance the idle clock", () => {
  const update = idleRoutine();
  for (const [mode, reduced] of [
    ["resting", false],
    ["cheering", false],
    ["idle", true],
  ]) {
    for (let i = 0; i < 400; i++) {
      const pose = update(0.05, mode, {}, reduced);
      assert.equal(pose.offset, 0);
      assert.equal(pose.bend + pose.watch, 0);
    }
  }
});
