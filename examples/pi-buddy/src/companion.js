import { MathUtils } from "three";
import { homeYaw, idleRoutine, pace } from "./idle.js";

const { smoothstep, lerp, clamp } = MathUtils;
export const home = { x: 1.51, z: -0.414, yaw: homeYaw };
export const bench = { x: 0.674, z: -6.14 };
export const clock = { x: -1.264, y: 4.261, z: -7.04 };
export const bloom = { x: 1.59, z: -2.57 };
const picking = { x: bloom.x + 0.06, z: bloom.z + 1.02, yaw: Math.PI };
const giving = { x: 2.02, z: 0.61, yaw: 0.79 };
const vase = { x: 1.14, z: 1.52, yaw: -Math.PI / 2 };
const seat = { x: bench.x + 0.83, z: bench.z + 0.526, yaw: Math.PI / 2 };
const platformEnd = 3.94;

// Leave clearance for both boots at the platform edge and for the workbench,
// signal, luggage and crates on the other side of the path.
export function destination({ x, z }) {
  if (x < 0.15 || x > 2.71 || z < -6.8 || z > 4.32) return;
  if (x < 0.87 && z > -1.48 && z < 2.8) return;
  return { x: clamp(x, 1.29, 2.22), z: clamp(z, -6.46, platformEnd), yaw: 0.71 };
}

const shortest = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const walkTo = (point) => ({ kind: "walk", point });
const stay = (kind, duration) => ({ kind, duration });
export const waveSeconds = 1.664;
const tapReactions = { wave: waveSeconds, five: 1.43, tidy: 1.5, tip: 1.72, hop: 1.38, peek: 2.12 };

// Turn, plant alternate feet, then turn towards the object. Compute the
// route only when it starts so a new tap can redirect a walk at any frame.
function route(from, to, hurry) {
  const dx = to.x - from.x,
    dz = to.z - from.z;
  const distance = Math.hypot(dx, dz);
  const steps = distance > 0.05 ? Math.ceil(distance / (hurry ? 0.436 : 0.323)) : 0;
  const heading = steps ? Math.atan2(dx, dz) : from.yaw;
  const turn = shortest(from.yaw, heading);
  const settle = shortest(heading, to.yaw);
  const before = Math.abs(turn) * (hurry ? 0.064 : 0.166);
  const along = steps ? (steps + 1) * (hurry ? 0.092 : 0.217) : 0;
  const after = Math.abs(settle) * (hurry ? 0.065 : 0.164);
  const duration = Math.max(0.01, before + along + after);
  return {
    duration,
    sample(t, gait, pos) {
      const a = before ? smoothstep(t, 0, before) : 1;
      const b = along ? clamp((t - before) / along, 0, 1) : 1;
      const c = after ? smoothstep(t, before + along, duration) : 1;
      pace(gait, b * (steps + 1), steps, false, 1, steps ? distance / steps : 0);
      const u = steps ? gait.offset / distance : smoothstep(t, 0, duration);
      pos.x = lerp(from.x, to.x, u);
      pos.z = lerp(from.z, to.z, u);
      pos.yaw = t >= duration ? to.yaw : from.yaw + turn * a + settle * c;
      gait.walk = Math.min(1, b * 6, (1 - b) * 6);
      gait.lift += 0.54 * (Math.sin(a * 2 * Math.PI) + Math.sin(c * 2 * Math.PI));
    },
  };
}

const still = { left: 0, right: 0, lift: 0, gait: 0, walk: 0, sweep: 0, bend: 0, watch: 0, turn: 0, look: 0 };

// All play is local to one open card. A single queue owns the legs and
// right claw, including the short return trip when Pi needs the keyboard.
export function companion(random = Math.random) {
  const pos = { ...home };
  const gait = {};
  const play = {
    kind: "",
    age: 0,
    rub: 0,
    inviting: 0,
    stretching: 0,
    stretch: 0,
    wave: 0,
    palm: 0,
    slap: 0,
    tidy: 0,
    tip: 0,
    nod: 0,
    cheer: 0,
    crouch: 0,
    air: 0,
    peek: 0,
    uncover: 0,
    bench: 0,
    carry: 0,
    offer: 0,
    place: 0,
    joy: 0,
    glance: 0,
    look: 0,
    stroke: 0,
    side: 1,
    waveSide: 1,
    flowers: 0,
    inHand: false,
  };
  let anchor = home;
  let wander = idleRoutine();
  let queue = [],
    elapsed = 0,
    returning = false;
  let quiet = 0,
    next = 32,
    inviteFlower = false,
    working = 0;
  let accepted = false;
  let drag = 0;
  let remaining = [],
    lastReaction;
  function finishGift() {
    if (accepted) play.flowers++;
    accepted = play.inHand = false;
  }
  function settle() {
    // The last interaction sets the starting point of the next idle stroll.
    // Keep the keyboard's fixed position separate from that moving origin.
    returning = false;
    anchor = { ...pos };
    wander = idleRoutine({ yaw: homeYaw + shortest(homeYaw, pos.yaw), room: platformEnd - pos.z });
  }
  function run(...steps) {
    queue = steps;
    if (play.bench > 0) queue.unshift(stay("rise", 0.55 * play.bench));
    elapsed = 0;
    quiet = 0;
    if (!queue.length) settle();
  }
  function offerFlower() {
    run(
      walkTo(picking),
      stay("pick", 1.7),
      walkTo(giving),
      stay("offer", 9),
      walkTo(picking),
      stay("replace", 1.58),
      walkTo(anchor),
    );
  }
  function reactToTap() {
    // Draw each gesture once per round, avoiding a repeat across rounds.
    if (!remaining.length) remaining = Object.keys(tapReactions);
    const options = remaining.filter((name) => name !== lastReaction);
    const kind = options[Math.floor(random() * options.length)];
    remaining.splice(remaining.indexOf(kind), 1);
    lastReaction = kind;
    if (kind === "wave") play.waveSide = random() < 0.6 ? 1 : -1;
    if (kind === "five") play.side = random() < 0.5 ? 1 : -1;
    run(stay(kind, tapReactions[kind]));
  }
  function act(kind, point) {
    if (returning || accepted) return false;
    quiet = 0;
    if (play.kind === "offer" && ["flower", "head", "body"].includes(kind)) {
      accepted = true;
      run(stay("thanks", 1.02), walkTo(vase), stay("place", 1.92), stay("admire", 0.85), walkTo(anchor));
      return;
    }
    if (kind === "flower" && (play.inHand || play.flowers >= 3)) return false;
    finishGift();
    if (kind === "head" || kind === "body") reactToTap();
    else if (kind === "bench") {
      if (play.kind === "bench") run();
      else run(walkTo(seat), stay("bench", 12.5), stay("rise", 0.65));
    } else if (kind === "ground") run(walkTo(point), stay("explore", 3.65));
    else if (kind === "flower") offerFlower();
    else if (kind === "clock")
      run(walkTo({ ...pos, yaw: Math.atan2(clock.x - pos.x, clock.z - pos.z) }), stay("clock", 2.47));
    else if (kind === "stroke" || kind === "stretch") {
      drag = 0;
      run(stay(kind, Infinity));
    }
  }
  function release(completed = true) {
    // The pointer may be released while the robot is still getting up.
    const held = queue.find((step) => step.duration === Infinity);
    if (!held) return;
    if (!completed) return run();
    run(held.kind === "stretch" ? stay("rebound", 0.52) : stay("content", 0.35));
  }
  function update(dt, mode, pose, reduced, automatic) {
    const idle = mode === "idle";
    if (!idle) {
      quiet = 0;
      if (mode === "typing" || mode === "tool" || mode === "compacting") working += dt;
      else if (mode === "bowing" && working > 30 && automatic) {
        next = 1.5;
        inviteFlower = false;
      }
      const away = Math.hypot(anchor.x - home.x, anchor.z - home.z) > 0.001;
      if (!returning && (queue.length || (away && mode !== "sitting"))) {
        finishGift();
        returning = true;
        if (mode === "sitting") run();
        else run(walkTo(home));
      }
    } else {
      working = 0;
      if (automatic && !reduced && !queue.length && !pose.pet && !pose.sitting && !pose.typing) {
        quiet += dt;
        // Let both feet settle and finish the turn back from the verge.
        if (quiet >= next && Math.abs(pos.z - anchor.z) < 0.01 && Math.abs(pos.yaw - home.yaw) < 0.02) {
          if (inviteFlower && play.flowers < 3) offerFlower();
          else run(stay("invite", 6.6));
          inviteFlower = !inviteFlower;
          next = 40 + random() * 10;
        }
      }
    }
    const step = queue[0];
    if (step && !pose.sitting && !pose.typing) {
      if (step.point && !step.route) {
        step.route = route({ ...pos }, step.point, returning);
        step.duration = step.route.duration;
      }
      elapsed += dt;
      if (reduced && step.point) elapsed = step.duration;
      play.kind = step.kind;
      play.age = elapsed;
      Object.assign(gait, still);
      if (step.route) step.route.sample(elapsed, gait, pos);
      if (step.kind === "pick" || step.kind === "replace") {
        gait.bend = smoothstep(elapsed, 0, 0.66) * (1 - smoothstep(elapsed, 0.95, step.duration));
        if (elapsed >= 0.81) play.inHand = step.kind === "pick";
      }
      if (step.kind === "place" && elapsed >= 1.09) finishGift();
      gait.yaw = pos.yaw;
      gait.offset = pos.z - home.z;
      gait.x = pos.x - home.x;
      pose.idle = gait;
      if (elapsed >= step.duration) {
        queue.shift();
        elapsed = 0;
        if (!queue.length) settle();
      }
    } else {
      play.kind = "";
      pose.idle = wander(dt, mode, pose, reduced);
      pos.x = anchor.x;
      pos.z = anchor.z + pose.idle.offset;
      pos.yaw = pose.idle.yaw;
      pose.idle.x = pos.x - home.x;
      pose.idle.offset = pos.z - home.z;
    }

    const { kind, age } = play;
    const ease = 1 - Math.exp(-dt * 13);
    const blend = (key, amount) => {
      play[key] = lerp(play[key], Number(amount), ease);
      if (play[key] < 0.001) play[key] = 0;
    };
    const pulse = (a, b, c, d) => smoothstep(age, a, b) * (1 - smoothstep(age, c, d));
    blend("rub", kind === "stroke" || kind === "content");
    blend("inviting", kind === "invite");
    blend("stretching", kind === "stretch" || kind === "rebound");
    if (kind === "rebound" && !reduced) {
      // A damped return sampled from the actual pose at release, even at low FPS.
      step.start ??= play.stretch;
      play.stretch = step.start * Math.exp(-9 * age) * (Math.cos(15 * age) + 0.6 * Math.sin(15 * age));
    } else {
      const limit = drag < 0 ? 0.49 : 1.05;
      const height = kind === "stretch" ? limit * Math.tanh(drag / limit) : 0;
      play.stretch = lerp(play.stretch, height, reduced ? 1 : 1 - Math.exp(-dt * 32));
      if (Math.abs(play.stretch) < 0.0001) play.stretch = 0;
    }
    blend("wave", kind === "wave" && Math.sin(Math.PI * Math.min(1, age / waveSeconds)));
    blend("tidy", kind === "tidy" && pulse(0.04, 0.39, 0.98, 1.31));
    blend("palm", kind === "five" && age < 0.96);
    blend("slap", kind === "five" && pulse(0.21, 0.39, 0.44, 0.77));
    blend("tip", kind === "tip" && pulse(0, 0.34, 1.05, 1.45));
    blend("nod", kind === "tip" && pulse(0.34, 0.65, 0.74, 1.1));
    blend("peek", kind === "peek" && pulse(0, 0.38, 1.53, 1.91));
    blend("uncover", kind === "peek" && pulse(0.72, 1, 1.72, 1.98));
    blend("cheer", kind === "hop" && pulse(0.14, 0.39, 0.73, 1.07));
    // Compress before takeoff and absorb the landing. Under reduced motion
    // the arms still cheer while both boots stay on the platform.
    if (kind === "hop" && !reduced) {
      const flight = clamp((age - 0.29) / 0.5, 0, 1);
      play.air = 4 * flight * (1 - flight);
      play.crouch = pulse(0, 0.16, 0.18, 0.29) + 0.78 * pulse(0.79, 0.91, 0.94, 1.21);
    } else {
      play.air = Math.max(0, play.air - dt * 7);
      blend("crouch", 0);
    }
    if (kind === "rise") {
      step.start ??= play.bench;
      play.bench = step.start * (1 - smoothstep(age, 0, step.duration));
    } else play.bench = kind === "bench" ? smoothstep(age, 0, 0.77) : 0;
    blend("look", kind === "explore");
    blend("glance", kind === "clock" && pulse(0, 0.5, 1.45, 2.27));
    blend("carry", play.inHand);
    blend("offer", kind === "offer" || kind === "thanks");
    blend("place", kind === "place" && pulse(0, 0.64, 1.17, 1.8));
    blend("joy", kind === "thanks" || kind === "content" || (kind === "five" && age > 0.4));
    play.stroke = lerp(play.stroke, kind === "stroke" ? clamp(drag * 3, -1, 1) : 0, ease);
    return returning;
  }
  return {
    play,
    act,
    release,
    update,
    get active() {
      return queue.length > 0;
    },
    drag: (amount) => {
      drag = amount;
    },
  };
}
