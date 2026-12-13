import * as T from "three";
import { bench as seat, clock as clockCenter } from "./companion.js";
import { PI, bitmap, block, cable, drum, footprint, group, mesh, rect } from "./shapes.js";

const iron = 0x283831,
  brass = 0x90643c,
  oak = 0x865334;

// The platform runs along Z. Keep the walkway between the furniture and
// the edge clear, with the backs of the seats towards the retaining wall.
function waitingArea(p) {
  const bench = group(p, seat.x, 0, seat.z);
  bench.rotation.y = PI / 2;
  footprint(bench, 4, 1.42);
  for (let i = 0; i < 4; i++) {
    const wood = [oak, 0x996442, 0x71442a, 0x965c36][i];
    block(bench, wood, 3.14, 0.071, 0.153, 0, 0.544, i * 0.17 - 0.25);
    block(bench, wood, 3.14, 0.142, 0.065, 0, 0.74 + i * 0.168, -0.332 - i * 0.039).rotation.x = -0.23;
  }
  for (const s of [-1, 1]) {
    const x = s * 1.233;
    block(bench, iron, 0.089, 0.104, 0.799, x, 0.46, 0);
    block(bench, iron, 0.081, 0.914, 0.083, x, 0.889, -0.425).rotation.x = -0.23;
    for (const k of [-1, 1]) {
      block(bench, iron, 0.096, 0.458, 0.098, x, 0.233, k * 0.247).rotation.x = -k * 0.23;
      block(bench, iron, 0.138, 0.058, 0.188, x, 0.038, k * 0.295);
    }
    cable(bench, iron, 0.036, [
      [x, 0.84, -0.333],
      [x, 0.899, 0.18],
      [x, 0.804, 0.314],
      [x, 0.54, 0.24],
    ]);
  }
  // A leather case left on the seat.
  const bag = group(bench, 0.647, 0.883, 0);
  bag.rotation.y = -0.12;
  block(bag, 0x78391f, 0.934, 0.611, 0.343);
  block(bag, 0x432719, 0.941, 0.618, 0.032, 0, 0, 0.048);
  for (const s of [-1, 1]) {
    block(bag, 0x38281b, 0.085, 0.623, 0.355, s * 0.29, 0, 0);
    block(bag, 0xc0975a, 0.094, 0.086, 0.035, s * 0.29, 0.117, 0.178);
  }
  cable(bag, 0x38281b, 0.026, [
    [-0.114, 0.304, 0],
    [-0.096, 0.396, 0],
    [0.091, 0.396, 0],
    [0.114, 0.304, 0],
  ]);
}

function clockFace(rim) {
  const map = bitmap(128, 128, () => {});
  const c = map.image.getContext("2d");
  const dial = new T.MeshLambertMaterial({ map, emissiveMap: map, emissive: 0x9d793e });
  const face = mesh(rim, new T.CircleGeometry(0.608, 40), dial, 0, 0, 0.19);
  let lastMinute;

  function hand(turns, width, length, tail) {
    c.save();
    c.rotate(turns * 2 * PI);
    c.fillStyle = "#28221a";
    c.fillRect(-width / 2, -length, width, length + tail);
    c.restore();
  }

  // Read local wall time when the dial is in view, including the first
  // frame after a hidden tab resumes. The animation clock can be paused.
  face.onBeforeRender = () => {
    const now = Date.now();
    const minute = Math.floor(now / 60000);
    if (minute === lastMinute) return;
    lastMinute = minute;
    const local = new Date(now);
    const minutes = local.getMinutes();
    const hours = (local.getHours() % 12) + minutes / 60;

    rect(c, "#e3cf99", 0, 0, 128, 128);
    c.save();
    c.translate(64, 64);
    for (let i = 0; i < 60; i++) {
      rect(c, "#382c20", i % 5 ? -1 : -2, -60, i % 5 ? 2 : 4, i % 5 ? 5 : 13);
      c.rotate(PI / 30);
    }
    hand(hours / 12, 8, 32, 8);
    hand(minutes / 60, 6, 46, 9);
    c.restore();
    map.needsUpdate = true;
  };
}

function clock(p) {
  const post = group(p, clockCenter.x, 0, clockCenter.z);
  post.rotation.y = 0.944;
  footprint(post, 1.4, 1.4);
  drum(post, iron, 0.113, 3.83, 0, 1.93, 0);
  drum(post, iron, 0.219, 0.914, 0, 0.46, 0);
  for (const [y, r, h] of [
    [0.12, 0.344, 0.224],
    [0.91, 0.246, 0.143],
    [1.07, 0.158, 0.119],
    [3.44, 0.178, 0.196],
  ]) {
    drum(post, iron, r, h, 0, y, 0);
    drum(post, brass, r + 0.012, 0.036, 0, y + h * 0.28, 0);
  }
  for (const s of [-1, 1]) {
    cable(post, iron, 0.044, [
      [0, 3.16, 0],
      [s * 0.49, 3.52, 0],
      [s * 0.44, 3.84, 0],
    ]);
  }
  const rim = group(post, 0, clockCenter.y, 0);
  drum(rim, iron, 0.754, 0.307, 0, 0, 0, 40).rotation.x = PI / 2;
  drum(rim, brass, 0.69, 0.349, 0, 0, 0, 40).rotation.x = PI / 2;
  drum(rim, iron, 0.653, 0.372, 0, 0, 0, 40).rotation.x = PI / 2;
  clockFace(rim);
  drum(rim, brass, 0.046, 0.065, 0, 0, 0.202).rotation.x = PI / 2;
  drum(rim, iron, 0.092, 0.172, 0, 0.799, 0);
  drum(rim, brass, 0.138, 0.064, 0, 0.886, 0);
}

function freight(p) {
  for (const [x, y, z, turn] of [
    [-0.86, 0, 4.85, 0.09],
    [-1.03, 0, 6.39, -0.077],
    [-1.01, 1.145, 6.42, 0.13],
  ]) {
    const box = group(p, x, y, z);
    box.rotation.y = turn;
    if (!y) footprint(box, 2.53, 2.53);
    block(box, 0x46321e, 1.241, 1.112, 1.241, 0, 0.563, 0);
    for (let j = 0; j < 5; j++) {
      const v = j * 0.249 - 0.498;
      const wood = [0x896641, 0x70492a, 0x9c7449, 0x795638, 0x815735][j];
      block(box, wood, 0.043, 1.08, 0.233, 0.629, 0.562, v);
      block(box, wood, 0.233, 1.08, 0.043, v, 0.562, 0.629);
      block(box, wood, 0.233, 0.037, 1.239, v, 1.128, 0);
    }
    for (const s of [-1, 1]) {
      block(box, oak, 1.376, 0.126, 1.376, 0, 0.562 + s * 0.49, 0);
      block(box, brass, 0.124, 0.989, 0.08, s * 0.558, 0.563, 0.665);
      block(box, brass, 0.08, 0.989, 0.124, 0.665, 0.563, s * 0.558);
    }
    block(box, brass, 0.073, 0.119, 1.339, 0.674, 0.562, 0).rotation.x = 0.707;
    block(box, brass, 1.339, 0.119, 0.073, 0, 0.562, 0.674).rotation.z = -0.707;
  }
  const reel = group(p, 0.649, 0.665, 5.16);
  reel.rotation.y = 0.955;
  drum(reel, 0x222923, 0.469, 0.758, 0, 0, 0, 24).rotation.x = PI / 2;
  for (const s of [-1, 1]) {
    drum(reel, oak, 0.656, 0.09, 0, 0, s * 0.409, 24).rotation.x = PI / 2;
    drum(reel, iron, 0.194, 0.116, 0, 0, s * 0.419, 16).rotation.x = PI / 2;
  }
  mesh(reel, new T.TorusGeometry(0.618, 0.027, 5, 32), iron, 0, 0, 0.447);
  mesh(reel, new T.TorusGeometry(0.16, 0.026, 5, 20), brass, 0, 0, 0.476);
  for (let i = 0; i < 8; i++) {
    const a = (i * PI) / 4;
    block(reel, iron, 0.054, 0.054, 0.023, Math.sin(a) * 0.411, Math.cos(a) * 0.411, 0.459);
  }
  for (let i = 0; i < 7; i++) drum(reel, 0x151d1b, 0.481, 0.027, 0, 0, i * 0.106 - 0.318, 24).rotation.x = PI / 2;
}

export function platformEnds(p) {
  waitingArea(p);
  clock(p);
  freight(p);
}
