import assert from "node:assert/strict";
import test from "node:test";
import { companion, destination, home, bench } from "./src/companion.js";
import { advancePosture } from "./src/idle.js";
import { gestures } from "./src/interaction.js";

function setup({ reduced = false, automatic = true, random } = {}) {
  const ctrl = companion(random);
  const pose = { pet: 0, typing: 0, sitting: 0, bowing: 0, bowTime: 0 };
  const { play, act } = ctrl;
  function tick(seconds, mode = "idle") {
    for (let i = 0; i < Math.round(seconds * 30); i++) {
      const returning = ctrl.update(1 / 30, mode, pose, reduced, automatic);
      advancePosture(pose, returning ? "idle" : mode, 1 / 30, reduced);
      for (const key of ["yaw", "offset", "walk", "gait", "lift"]) assert.ok(Number.isFinite(pose.idle[key]), key);
      assert.ok(!(play.bench && (pose.typing || pose.sitting)));
    }
  }
  function until(kind, limit = 25) {
    for (let i = 0; i < limit * 30; i++) {
      tick(1 / 30);
      if (play.kind === kind) return;
    }
    assert.fail("Expected " + kind + ", got " + play.kind);
  }
  tick(0.1);
  return { ctrl, play, act, pose, tick, until };
}

test("a new destination redirects the current stride and stays clear of the rails and desk", () => {
  assert.equal(destination({ x: 3.42, z: 0 }), undefined);
  assert.equal(destination({ x: 0.7, z: 0.68 }), undefined);
  const { pose, act, tick, until } = setup();
  act("ground", destination({ x: 1.7, z: 3 }));
  tick(1.4);
  const here = pose.idle.offset;
  assert.ok(here > 0);
  const to = destination({ x: 2.65, z: -3.3 });
  act("ground", to);
  tick(1 / 30);
  assert.ok(Math.abs(pose.idle.offset - here) < 0.05);
  until("explore");
  assert.equal(pose.idle.offset, to.z - home.z);
  assert.ok(pose.idle.x + home.x < 2.4);
  until("");
  assert.equal(pose.idle.offset, to.z - home.z);
  assert.equal(pose.idle.x, to.x - home.x);
});

test("the bench uses the empty seat, gets up before walking and gives way to Pi", () => {
  const { pose, act, play, tick, until } = setup();
  act("bench");
  until("bench");
  tick(1);
  assert.equal(play.bench, 1);
  assert.ok(Math.abs(pose.idle.offset + home.z - bench.z) < 1);
  tick(0.25, "tool");
  assert.ok(play.bench > 0 && play.bench < 1);
  assert.equal(pose.typing, 0);
  tick(3, "tool");
  assert.equal(play.bench, 0);
  assert.equal(pose.typing, 1);
  assert.equal(play.kind, "");
});

test("head and body taps share one shuffle of all six reactions, even across rounds", () => {
  const names = ["wave", "five", "tidy", "tip", "hop", "peek"];
  for (const n of [0, 0.37, 0.999]) {
    const { play, act, tick, until } = setup({ random: () => n });
    let previous;
    for (let round = 0; round < 2; round++) {
      const reactions = new Set();
      for (let i = 0; i < names.length; i++) {
        act(i % 2 ? "head" : "body");
        tick(1 / 30);
        assert.notEqual(play.kind, previous);
        reactions.add(play.kind);
        previous = play.kind;
        tick(0.4);
        assert.equal(play.rub, 0);
        if (play.kind === "five") assert.ok(play.palm > 0.9 && play.slap > 0.7);
        else if (play.kind === "hop") assert.ok(play.air > 0.7 && play.cheer > 0.6);
        else assert.ok(play[play.kind] > 0.5, play.kind);
        until("", 2);
      }
      assert.deepEqual(reactions, new Set(names));
    }
  }
});

test("peekaboo reveals one eye, and a new task safely interrupts a jump", () => {
  const { play, act, tick, pose } = setup({ random: () => 0.999 });
  act("head");
  tick(0.6);
  assert.ok(play.peek > 0.9 && play.uncover === 0);
  tick(0.6);
  assert.ok(play.peek > 0.9 && play.uncover > 0.9);
  act("head");
  tick(0.54);
  assert.ok(play.air > 0.95);
  tick(1.5, "tool");
  assert.equal(play.air + play.cheer + play.peek + play.uncover, 0);
  assert.equal(pose.typing, 1);
});

test("reduced motion keeps the boots planted when cheering", () => {
  const { play, act, tick } = setup({ reduced: true, random: () => 0.75 });
  act("head");
  tick(0.54);
  assert.ok(play.cheer > 0.9);
  assert.equal(play.air + play.crouch, 0);
});

test("horizontal rubs settle without triggering a helmet tap reaction", () => {
  const { ctrl, play, act, tick, until } = setup();
  act("stroke");
  ctrl.drag(0.36);
  tick(0.5);
  assert.ok(play.rub > 0.99 && play.stroke > 0.9);
  ctrl.drag(-0.36);
  tick(0.5);
  assert.ok(play.stroke < -0.9);
  ctrl.release();
  ctrl.release();
  until("content", 0.1);
  until("", 0.6);
  assert.equal(play.wave + play.palm + play.tidy + play.tip + play.cheer + play.peek, 0);
});

test("a rub released while rising from the bench still completes", () => {
  const { ctrl, act, tick, until } = setup();
  act("bench");
  until("bench");
  tick(1);
  act("stroke");
  tick(0.2);
  ctrl.release();
  until("content", 1.5);
  until("");
});

test("vertical motion extends and compresses the chassis, then springs back without a pet reaction", () => {
  const { ctrl, play, act, tick, until } = setup();
  act("stretch");
  ctrl.drag(10);
  tick(0.4);
  assert.ok(play.stretch > 1 && play.stretch <= 1.05);
  ctrl.drag(-10);
  tick(0.4);
  assert.ok(play.stretch < -0.48 && play.stretch >= -0.49);
  assert.equal(play.rub, 0);
  ctrl.release();
  tick(0.2);
  assert.equal(play.kind, "rebound");
  assert.ok(play.stretch > 0 && play.stretch < 0.1);
  until("", 0.6);
  tick(0.2);
  assert.equal(play.stretch, 0);
  assert.equal(play.joy + play.palm + play.tidy, 0);
});

test("cancellation, reduced motion and a new Pi task skip the bounce and random reaction", () => {
  for (const kind of ["stroke", "stretch"]) {
    const { ctrl, play, act, tick, until } = setup();
    act(kind);
    ctrl.drag(0.8);
    tick(0.3);
    ctrl.release(false);
    until("", 0.2);
    act(kind);
    ctrl.drag(0.8);
    tick(0.3);
    tick(1, "typing");
    ctrl.release();
    tick(0.2);
    assert.equal(play.kind, "");
    assert.equal(play.stretch + play.rub + play.joy + play.palm + play.tidy, 0);
  }
  const { ctrl, play, act, tick } = setup({ reduced: true });
  act("stretch");
  ctrl.drag(1);
  tick(0.1);
  assert.ok(play.stretch > 0);
  ctrl.release();
  tick(1 / 30);
  assert.equal(play.stretch, 0);
});

test("tapping during a walk starts the next idle stroll right where the robot stopped", () => {
  const { act, tick, until, pose, ctrl } = setup({ automatic: false });
  tick(4.5);
  const here = pose.idle.offset;
  assert.ok(here > 0.1 && pose.idle.walk > 0);
  for (const kind of ["head", "body", "stroke", "stretch"]) {
    act(kind);
    tick(0.4);
    if (kind === "stroke" || kind === "stretch") ctrl.release();
    until("", 2);
    tick(2);
    assert.equal(pose.idle.offset, here);
  }
  tick(4.5);
  assert.ok(pose.idle.offset > here + 1.7);
  tick(12.4);
  assert.ok(Math.abs(pose.idle.offset - here) < 0.001);
});

test("a tap redirects a journey in place, with no drift during rest and a real walk back to Pi", () => {
  const { act, tick, until, pose } = setup();
  act("ground", destination({ x: 2, z: -5.4 }));
  tick(2.5);
  const { x, offset } = pose.idle;
  assert.ok(x > 0 && offset < -1);
  act("body");
  until("", 2.5);
  tick(2, "sitting");
  assert.equal(pose.sitting, 1);
  assert.equal(pose.idle.x, x);
  assert.equal(pose.idle.offset, offset);
  tick(0.5, "typing");
  assert.equal(pose.typing, 0);
  assert.equal(pose.idle.offset, offset);
  tick(1.6, "typing");
  assert.ok(pose.idle.offset > offset && pose.idle.offset < 0);
  tick(3, "typing");
  assert.equal(pose.typing, 1);
  assert.equal(pose.idle.x, 0);
  assert.equal(pose.idle.offset, 0);
});

test("strolls stay inside the platform at either end and still allow automatic invitations", () => {
  for (const z of [-6.6, 4.2]) {
    const { act, tick, until, pose } = setup();
    const to = destination({ x: 1.65, z });
    act("ground", to);
    until("explore");
    act("head");
    until("", 2.5);
    for (let i = 0; i < 30 * 30; i++) {
      tick(1 / 30);
      const current = home.z + pose.idle.offset;
      assert.ok(current >= -6.461 && current <= 3.941);
      assert.equal(pose.idle.x, to.x - home.x);
    }
    until("invite", 15);
    assert.ok(Math.abs(pose.idle.offset + home.z - to.z) < 0.01);
  }
});

test("an idle invitation accepts a helmet tap and a post-run invitation can expire", () => {
  const { act, tick, until, play } = setup({ random: () => 0.2 });
  until("invite", 45);
  tick(1);
  assert.ok(play.inviting > 0.95);
  assert.equal(play.palm, 0);
  act("head");
  until("five", 1);
  tick(0.51);
  assert.ok(play.joy > 0.5);
  tick(32, "typing");
  tick(3, "bowing");
  until("invite", 2);
  until("", 8);
  tick(15);
  assert.notEqual(play.kind, "invite");
});

test("automatic invitations alternate with flowers and respect manual and reduced motion", () => {
  const auto = setup();
  auto.until("invite", 45);
  auto.until("offer", 80);
  for (const flags of [{ reduced: true }, { automatic: false }]) {
    const { play, tick } = setup(flags);
    for (let i = 0; i < 180; i++) {
      tick(1);
      assert.equal(play.kind, "");
    }
  }
});

test("a declined flower returns to the verge, accepted flowers reach the cup once", () => {
  const { act, play, until, tick } = setup();
  act("flower");
  until("offer");
  assert.ok(play.inHand);
  until("replace");
  until("");
  assert.equal(play.flowers, 0);
  assert.ok(!play.inHand);
  for (const target of ["flower", "head", "body"]) {
    const start = play.flowers;
    act("flower");
    until("offer");
    act(target);
    act("flower");
    until("thanks");
    until("place");
    assert.equal(play.flowers, start);
    tick(1.3);
    assert.equal(play.flowers, start + 1);
    assert.ok(!play.inHand);
    until("");
  }
  assert.equal(act("flower"), false);
});

test("a Pi interruption clears play and preserves only flowers already accepted", () => {
  for (const phase of ["pick", "offer", "thanks", "place"]) {
    const { act, play, tick, until, pose } = setup();
    act("flower");
    const accepted = phase === "thanks" || phase === "place";
    if (accepted) {
      until("offer");
      act("flower");
    }
    until(phase);
    tick(3, "typing");
    assert.equal(pose.typing, 1);
    assert.equal(play.inHand, false);
    assert.equal(play.flowers, Number(accepted));
    tick(5);
    assert.equal(play.kind, "");
  }
});

function touchFixture() {
  const canvas = { style: {}, setPointerCapture() {} };
  const events = [];
  const input = gestures(canvas, {
    hit: () => ({ kind: "head" }),
    tap: ({ kind }) => events.push(kind),
    drag: (kind, x, y) => events.push([kind, x, y]),
    orbit: () => events.push("orbit"),
    zoom: (scale) => events.push(scale),
    look: () => {},
    release: (completed) => events.push(completed ? "release" : "cancel"),
  });
  const finger = (clientX, clientY = 0, pointerId = 1) => ({
    pointerId,
    clientX,
    clientY,
    button: 0,
    pointerType: "touch",
  });
  return { canvas, input, events, finger };
}

test("a finger locks to the initial drag axis until release, leaving small movements as taps", () => {
  const { canvas, events, finger } = touchFixture();
  canvas.onpointerdown(finger(0));
  canvas.onpointermove(finger(3, 2));
  canvas.onpointerup(finger(3, 2));
  canvas.onpointerdown(finger(0));
  canvas.onpointermove(finger(12, -3));
  canvas.onpointermove(finger(-1, 15));
  canvas.onpointerup(finger(-1, 15));
  canvas.onpointerdown(finger(0));
  canvas.onpointermove(finger(1, -12));
  canvas.onpointermove(finger(20, 11));
  canvas.onpointerup(finger(20, 11));
  assert.deepEqual(events, [
    "head",
    "stroke",
    ["stroke", 12, -3],
    ["stroke", -1, 15],
    "release",
    "stretch",
    ["stretch", 1, -12],
    ["stretch", 20, 11],
    "release",
  ]);
});

test("pinching or losing pointer capture cancels the gesture without a pet reaction", () => {
  const { canvas, input, events, finger } = touchFixture();
  canvas.onpointerdown(finger(0));
  canvas.onpointermove(finger(20));
  canvas.onpointerdown(finger(120, 0, 2));
  canvas.onpointermove(finger(170, 0, 2));
  canvas.onpointerup(finger(20));
  canvas.onpointerup(finger(170, 0, 2));
  canvas.onpointerdown(finger(0));
  canvas.onpointermove(finger(0, 16));
  canvas.onlostpointercapture(finger(0, 16));
  canvas.onpointerup(finger(0, 16));
  input.dispose();
  assert.deepEqual(events, ["stroke", ["stroke", 20, 0], "cancel", 1.5, "stretch", ["stretch", 0, 16], "cancel"]);
});
