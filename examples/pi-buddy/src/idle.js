import { MathUtils } from "three";

const { clamp, lerp, smoothstep } = MathUtils;
export const homeYaw = 0.334;
const stride = 0.3;

// A planted boot stays at step i while the other passes it. Start and finish
// with half strides so both boots meet at the ends of the walk.
function pace(out, phase, count, returning, weight) {
  const i = Math.min(count, Math.floor(phase));
  const f = phase - i;
  const from = Math.max(0, i - 1);
  const to = Math.min(count, i + 1);
  const hip = 0.5 * (i + lerp(from, to, f));
  const foot = lerp(from, to, smoothstep(f, 0, 1));
  const side = i % 2 ? -1 : 1;
  out.offset = stride * (returning ? count - hip : hip);
  out.left = ((side === -1 ? foot : i) - hip) * stride * weight;
  out.right = ((side === 1 ? foot : i) - hip) * stride * weight;
  out.lift = side * Math.sin(f * Math.PI) ** 2 * weight;
  out.gait = (out.right - out.left) / stride;
}

// Alternate a trip to the grass with a shorter stroll to watch the tracks.
// This clock advances only in idle, independently of the canopy and butterfly.
export function idleRoutine() {
  let clock = 0;
  let trip = 0;
  let weight = 1;
  const out = {};
  return (dt, mode, pose, reduced) => {
    const idle = mode === "idle" && !pose.typing && !pose.pet;
    if (reduced || pose.typing === 1) clock = 0;
    else if (idle) clock += dt;
    // Stop reaching immediately on a new run, keeping the current location
    // as the start of the walk to the keyboard.
    weight = reduced ? 0 : clamp(weight + (idle ? 1 : -1) * dt * 4.5, 0, 1);
    const meadow = trip % 2 === 0;
    const count = meadow ? 6 : 4;
    const duration = (count + 1) * 0.365;
    const depart = meadow ? 3.45 : 5.4;
    const arrive = depart + duration;
    const leave = arrive + (meadow ? 9.35 : 5.7);
    const back = leave + duration;
    const returning = clock >= leave;
    const phase = clamp((clock - (returning ? leave : depart)) / duration, 0, 1);
    pace(out, phase * (count + 1), count, returning, weight);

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
    out.yaw = lerp(homeYaw, Math.PI * pivot + 1.04 * watch, away);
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
