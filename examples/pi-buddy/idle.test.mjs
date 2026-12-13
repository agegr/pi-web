import assert from "node:assert/strict";
import test from "node:test";
import { advancePosture, homeYaw, idleCamera, idleRoutine } from "./src/idle.js";

test("camera drift waits for continuous idle, respects a manual view and restarts only after reset", () => {
  const home = { yaw: 0.861, pitch: 0.389, zoom: 1 };
  const view = { ...home };
  const drift = idleCamera(home, view);
  drift.advance(24, true);
  assert.deepEqual(view, home);
  drift.advance(9, true);
  assert.ok(view.yaw !== home.yaw && Math.abs(view.yaw - home.yaw) < Math.PI / 180);
  assert.ok(Math.abs(view.pitch - home.pitch) < Math.PI / 360);
  drift.advance(1, false);
  assert.deepEqual(view, home);
  drift.hold();
  const manual = { yaw: 1.28, pitch: 0.53, zoom: 1.37 };
  Object.assign(view, manual);
  for (const idle of [true, false, true]) drift.advance(45, idle);
  assert.deepEqual(view, manual);
  drift.reset();
  drift.advance(23, true);
  assert.deepEqual(view, home);
  drift.advance(8, true);
  assert.notEqual(view.pitch, home.pitch);
});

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
    ["sitting", false],
    ["bowing", false],
    ["idle", true],
  ]) {
    for (let i = 0; i < 400; i++) {
      const pose = update(0.05, mode, {}, reduced);
      assert.equal(pose.offset, 0);
      assert.equal(pose.bend + pose.watch, 0);
    }
  }
});

test("the robot finishes standing before walking, even if interrupted mid-squat", () => {
  for (const frames of [14, 54]) {
    const pose = { typing: 0, sitting: 0, bowing: 0, bowTime: 0 };
    for (let i = 0; i < frames; i++) advancePosture(pose, "sitting", 1 / 30, false);
    assert.ok(pose.sitting > 0);
    for (let i = 0; i < 60; i++) {
      advancePosture(pose, "tool", 1 / 30, false);
      assert.equal(pose.sitting * pose.typing, 0);
    }
    assert.equal(pose.typing, 1);
    for (let i = 0; i < 90; i++) {
      advancePosture(pose, "sitting", 1 / 30, false);
      assert.equal(pose.sitting * pose.typing, 0);
    }
    assert.equal(pose.sitting, 1);
  }
});

test("a single bow starts after stepping away, hand first, then returns upright", () => {
  const pose = { typing: 1, sitting: 0, bowing: 0, bowTime: 0 };
  let dips = 0;
  for (let i = 0; i < 90; i++) {
    const lastDip = pose.dip;
    advancePosture(pose, "bowing", 1 / 30, false);
    if (pose.typing) assert.equal(pose.salute, 0);
    if (pose.dip === 1 && lastDip !== 1) {
      assert.equal(pose.salute, 1);
      dips++;
    }
  }
  assert.equal(dips, 1);
  assert.equal(pose.dip, 0);
  assert.equal(pose.salute, 0);
});
