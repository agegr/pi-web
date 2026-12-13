import { MathUtils } from "three";
import { bowSeconds } from "./reactions.js";

const { clamp, lerp, smoothstep } = MathUtils;
export const homeYaw = 0.334;
const stride = 0.3;

// Orbit less than a degree. A drag, zoom or close-up owns the camera
// until Reset, including when another run starts and finishes.
export function idleCamera(home, target) {
  let elapsed = 0;
  let manual = false;
  return {
    advance(dt, idle) {
      if (manual) return;
      elapsed = idle ? elapsed + dt : 0;
      const t = Math.max(0, elapsed - 24);
      const fade = smoothstep(t, 0, 7);
      target.yaw = home.yaw + fade * 0.016 * Math.sin(t * 0.16);
      target.pitch = home.pitch + fade * 0.008 * Math.sin(t * 0.21);
    },
    hold() {
      manual = true;
    },
    reset() {
      manual = false;
      elapsed = 0;
      Object.assign(target, home);
    },
  };
}

// The legs can either fold or walk. Reverse a partial sit from its current
// frame, and finish getting up before taking the first step to the terminal.
export function advancePosture(pose, mode, dt, reduced) {
  const working = mode === "typing" || mode === "tool" || mode === "compacting";
  const sit = mode === "sitting";
  const walk = reduced ? 1 : dt / 0.86;
  const rise = reduced ? 1 : dt / (mode === "idle" ? 1.35 : 0.78);
  if (!working) pose.typing = Math.max(0, pose.typing - walk);
  if (!sit) pose.sitting = Math.max(0, pose.sitting - rise);
  if (working && !pose.sitting) pose.typing = Math.min(1, pose.typing + walk);
  if (sit && !pose.typing) pose.sitting = reduced ? 1 : Math.min(1, pose.sitting + dt / 1.65);

  // Leave time to walk back from the keyboard, bow once, and straighten.
  const greeting = mode === "bowing";
  pose.bowTime = greeting ? pose.bowTime + dt : 0;
  const lower = greeting && !pose.typing && !pose.sitting && pose.bowTime < bowSeconds - 0.94;
  const amount = reduced ? 1 : dt / (greeting ? 0.88 : 0.24);
  pose.bowing = clamp(pose.bowing + (lower ? amount : -amount), 0, 1);
  pose.salute = smoothstep(pose.bowing, 0, 0.56);
  pose.dip = smoothstep(pose.bowing, 0.41, 1);
  return working;
}

// A planted boot stays at step i while the other passes it. Start and finish
// with half strides so both boots meet at the ends of the walk.
export function pace(out, phase, count, returning, weight, length = stride) {
  const i = Math.min(count, Math.floor(phase));
  const f = phase - i;
  const from = Math.max(0, i - 1);
  const to = Math.min(count, i + 1);
  const hip = 0.5 * (i + lerp(from, to, f));
  const foot = lerp(from, to, smoothstep(f, 0, 1));
  const side = i % 2 ? -1 : 1;
  out.offset = length * (returning ? count - hip : hip);
  out.left = ((side === -1 ? foot : i) - hip) * length * weight;
  out.right = ((side === 1 ? foot : i) - hip) * length * weight;
  out.lift = side * Math.sin(f * Math.PI) ** 2 * weight;
  out.gait = (out.right - out.left) / stride;
}

// Alternate a trip to the grass with a shorter stroll to watch the tracks.
// This clock advances only in idle, independently of the canopy and butterfly.
export function idleRoutine({ yaw = homeYaw, room = Infinity } = {}) {
  let clock = 0;
  let trip = 0;
  let weight = 1;
  const out = {};
  return (dt, mode, pose, reduced) => {
    const idle = mode === "idle" && !pose.typing && !pose.sitting && !pose.pet;
    if (reduced || pose.typing === 1) clock = 0;
    else if (idle) clock += dt;
    // Stop reaching immediately on a new run, keeping the current location
    // as the start of the walk to the keyboard.
    weight = reduced ? 0 : clamp(weight + (idle ? 1 : -1) * dt * 4.5, 0, 1);
    const meadow = trip % 2 === 0;
    const count = meadow ? 6 : 4;
    const reverse = count * stride > room;
    const duration = (count + 1) * 0.365;
    const depart = meadow ? 3.45 : 5.4;
    const arrive = depart + duration;
    const leave = arrive + (meadow ? 9.35 : 5.7);
    const back = leave + duration;
    const returning = clock >= leave;
    const phase = clamp((clock - (returning ? leave : depart)) / duration, 0, 1);
    pace(out, phase * (count + 1), count, returning, weight);
    if (reverse) out.offset = -out.offset;

    const envelope = (a, b, c, d) => smoothstep(clock, a, b) * (1 - smoothstep(clock, c, d));
    const away = envelope(depart - 0.64, depart, back, back + 1.05);
    const pivot = smoothstep(clock, leave - 1.26, leave);
    const settle = smoothstep(clock, back, back + 1.05);
    const pause = clock - arrive;
    out.walk =
      weight *
      (envelope(depart, depart + 0.25, arrive - 0.25, arrive) + envelope(leave, leave + 0.25, back - 0.25, back));
    out.bend = meadow ? weight * envelope(arrive + 2.05, arrive + 3.15, arrive + 6.04, arrive + 7.22) : 0;
    out.sweep = Math.sin((pause - 3.15) * 3.72);
    const watch = meadow ? 0 : envelope(arrive + 0.5, arrive + 1.46, arrive + 3.35, arrive + 4.2);
    out.watch = weight * watch;
    const facing = lerp(yaw, homeYaw, smoothstep(clock, 0, 0.84));
    const direction = Math.PI * pivot + 1.04 * watch;
    out.yaw = lerp(facing, reverse ? Math.PI - direction : direction, away);
    // Small successive foot lifts during the about-face.
    out.lift += weight * 0.68 * (Math.sin(pivot * 4 * Math.PI) + Math.sin(settle * 4 * Math.PI));
    out.turn = weight * (Math.sin(pivot * Math.PI) - Math.sin(settle * Math.PI));
    out.look = meadow ? weight * envelope(arrive + 5.97, arrive + 7.2, leave - 1.63, leave - 0.83) : 0;
    if (clock >= back + 3.2) {
      clock = 0;
      trip++;
    }
    return out;
  };
}
