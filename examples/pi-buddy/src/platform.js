import { consoleFrame, terminal } from "./terminal.js";
import { platformEnds } from "./platform-ends.js";
import { PI, batch, bitmap, block, cable, drum, flat, footprint, group, halo, picture, pixels, random, rect } from "./shapes.js";

const soot = 0x151f1e,
  rust = 0x703e24,
  steel = 0x34433d,
  porcelain = 0xe7dec2;
const patina = 0x496353,
  slate = 0x374640;

function rails(p) {
  const rng = random(1974);
  block(p, 0x343c30, 56, 0.6, 56, 0, -0.728, 0);
  block(p, 0x585945, 7.9, 0.362, 49, -1.29, -0.191, 0);
  for (let j = -13; j <= 13; j++) {
    const z = j * 1.841;
    for (let k = 0; k < 4; k++)
      block(
        p,
        [0x62604b, 0x525647, 0x68664e, 0x585748][(j * j + k) % 4],
        1.964,
        0.063,
        1.823,
        1.622 - 1.971 * k,
        -0.024,
        z,
      );
    block(p, 0x7c7961, 0.216, 0.337, 1.826, 2.59, -0.159, z);
    block(p, 0xada784, 0.074, 0.015, 1.813, 2.383, 0.011, z);
    block(p, 0x353b2f, 0.097, 0.105, 1.827, 2.677, -0.288, z);
  }
  for (let i = -38; i <= 38; i++) {
    const z = i * 0.639;
    block(p, [0x4d3929, 0x483931, 0x372e22, 0x483e32][(i * i) % 4], 2.479, 0.138, 0.247, 4.173, -0.334, z);
    for (const x of [3.421, 4.912]) {
      block(p, rust, 0.331, 0.042, 0.214, x, -0.246, z);
      for (const s of [-1, 1]) block(p, steel, 0.056, 0.055, 0.06, x + s * 0.119, -0.206, z);
    }
  }
  for (const x of [3.421, 4.912]) {
    block(p, 0x62412d, 0.134, 0.039, 49, x, -0.213, 0);
    block(p, 0x604e3c, 0.06, 0.127, 49, x, -0.141, 0);
    block(p, 0x8c8574, 0.105, 0.054, 49, x, -0.067, 0);
    block(p, 0xd7c9a1, 0.026, 0.015, 49, x - 0.037, -0.039, 0);
  }
  for (let i = 0; i < 2310; i++) {
    const x = 2.7 + 3.49 * rng(),
      z = i < 1413 ? (rng() - 0.5) * 21.8 : (i % 2 ? -1 : 1) * (10.9 + rng() * 10);
    block(
      p,
      [0x394135, 0x8a8064, 0x766d5b, 0x554e3b][i % 4],
      0.051 + rng() * 0.114,
      0.061 + rng() * 0.104,
      0.162,
      x,
      -0.379,
      z,
    ).rotation.set(rng() * 0.503, rng() * 3, rng() * 0.371);
  }
  for (let i = 0; i < 33; i++) {
    const z = -19.24 + i * 1.36;
    for (let k = 0; k < 3; k++)
      block(p, [0x48554b, 0x46584d, 0x4c6055][(k + i) % 3], 0.38, 1.036, 1.337, -4.85, k * 1.063 + 0.5, z);
    block(p, 0x647062, 0.502, 0.157, 1.361, -4.85, 3.213, z);
    if (i % 2 === 1) {
      block(p, steel, 0.113, 1.145, 0.118, -4.751, 3.761, z);
      block(p, steel, 0.072, 0.062, 2.738, -4.751, 4.259, z + 1.36);
    }
  }
}

function workbench(a) {
  const { deskTop } = consoleFrame;
  const enamel = 0x92977a;
  // The worn top reaches past the keyboard, with room for the cup on the left.
  block(a, 0x805735, 2.44, 0.106, 2.01, -0.21, deskTop - 0.053, 0.241);
  block(a, 0xad8252, 2.445, 0.019, 2.015, -0.21, deskTop - 0.018, 0.241);
  block(a, steel, 2.31, 0.091, 1.876, -0.21, 0.809, 0.234);
  for (const s of [-1, 1]) {
    const x = -0.21 + s * 1.018;
    for (const z of [-0.496, 0.934]) {
      block(a, enamel, 0.213, 0.751, 0.21, x, 0.432, z);
      block(a, 0xc2bc97, 0.041, 0.704, 0.019, x + 0.083 * s, 0.425, z + 0.105);
      block(a, steel, 0.237, 0.116, 0.237, x, 0.108, z);
      block(a, soot, 0.284, 0.064, 0.28, x, 0.04, z);
      footprint(a, 0.71, 0.71, x, z);
      for (const y of [0.217, 0.69]) drum(a, 0x382d20, 0.025, 0.023, x, y, z + 0.109, 6).rotation.x = PI / 2;
    }
    block(a, slate, 0.122, 0.108, 1.38, x, 0.238, 0.219);
    block(a, enamel, 0.174, 0.181, 1.667, x, 0.707, 0.22);
  }
  block(a, slate, 2.06, 0.113, 0.108, -0.21, 0.235, -0.496);
  block(a, soot, 1.851, 0.167, 0.78, -0.21, 0.687, 0.662);
  block(a, enamel, 1.794, 0.158, 0.058, -0.21, 0.689, 1.062);
  for (const x of [-0.372, -0.048]) block(a, soot, 0.061, 0.066, 0.101, x, 0.69, 1.117);
  block(a, 0xc29b68, 0.389, 0.041, 0.043, -0.21, 0.691, 1.168);
}

function consoleUnit(p) {
  const { x, z, yaw } = consoleFrame;
  const a = group(p, x, 0, z);
  a.rotation.y = yaw;
  workbench(a);
  const unit = group(p, -0.9, 0, -1.146);
  unit.rotation.y = PI / 2;
  block(unit, 0x414d43, 0.918, 0.192, 0.864, 0, 0.104, 0);
  block(unit, 0xada98a, 0.854, 1.836, 0.801, 0, 1.087, 0);
  block(unit, 0x6c795e, 0.825, 0.672, 0.112, 0, 1.606, 0.388);
  block(unit, 0xd7cca9, 0.743, 0.555, 0.053, 0, 1.592, 0.454);
  for (let i = 0; i < 9; i++) block(unit, 0x555743, 0.663, 0.028, 0.018, 0, 1.143 - i * 0.059, 0.41);
  block(unit, slate, 0.379, 0.236, 0.057, 0, 1.597, 0.504);
  for (let j = 0; j < 3; j++)
    block(unit, flat(j === 0 ? 0xd36c37 : 0xc0ff91), 0.069, 0.051, 0.029, -0.112 + j * 0.112, 1.635, 0.539);
  block(unit, steel, 0.662, 0.412, 0.564, 0, 2.198, -0.046);
  block(unit, porcelain, 0.68, 0.108, 0.599, 0, 2.447, -0.035);
  cable(a, 0x534b34, 0.024, [
    [0.47, 0.811, 0.21],
    [0.623, 0.346, -0.046],
    [0.878, 0.044, -0.611],
    [1.38, 0.15, -0.748],
    [1.309, 1.268, -0.775],
  ]);
  return terminal(a);
}

function gantry(p) {
  const a = group(p, -2.319, 0, 0.183);
  a.rotation.y = PI / 2;
  for (const x of [-3.3, 0.314, 3.458]) {
    block(a, 0x503e28, 0.178, 6.793, 0.227, x, 3.351, 0);
    for (const z of [-0.153, 0.143]) block(a, 0x704932, 0.347, 6.817, 0.052, x, 3.345, z);
    block(a, 0x80583d, 0.483, 0.509, 0.437, x, 0.254, 0);
    for (let i = 0; i < 4; i++) {
      block(a, 0x292e21, 0.41, 0.077, 0.411, x, 0.721 + i * 1.538, 0);
      drum(a, 0x8f7753, 0.045, 0.056, x, i * 1.538 + 0.671, 0.199, 6).rotation.x = PI / 2;
    }
  }
  for (const y of [5.21, 6.139]) block(a, 0x513c27, 7.35, 0.214, 0.265, 0, y, 0);
  for (let i = -3; i < 3; i++)
    block(a, 0x543727, 0.091, 1.352, 0.107, i * 1.12 + 0.491, 5.683, 0.057).rotation.z = i % 2 ? 0.87 : -0.87;
  for (let i = 0; i < 7; i++) block(a, 0x33473d, 0.913, 4.862, 0.128, -2.806 + i * 0.927, 2.629, -0.271);
  for (let i = 0; i < 5; i++) {
    const x = -2.893 + i * 1.206;
    block(a, steel, 0.839, 0.568, 0.454, x, 0.482, 0.109);
    block(a, soot, 0.751, 0.062, 0.048, x, 0.567, 0.338);
    for (let j = 0; j < 7; j++) block(a, 0x61735b, 0.054, 0.129, 0.053, x - 0.289 + j * 0.097, 0.379, 0.339);
  }
  // Transformers, porcelain insulators and sagging power and signal cables.
  const cableColors = [0x292921, 0x554536, 0x27271f, 0x1d2422, 0x383831];
  for (let i = 0; i < 3; i++) {
    const x = -2.624 + i * 1.129;
    const unit = group(a, x, 2.174 + 0.421 * i, 0.386);
    unit.rotation.x = -0.152;
    block(unit, 0x32473f, 0.982, 1.091, 0.807);
    block(unit, 0x546557, 0.91, 0.872, 0.081, 0, 0.038, 0.431);
    block(unit, 0x233229, 1.027, 0.102, 0.941, 0, 0.571, 0);
    for (let k = 0; k < 6; k++) block(unit, steel, 0.063, 0.68, 0.128, -0.362 + k * 0.082, 0.036, 0.488);
    block(unit, soot, 0.257, 0.327, 0.088, 0.267, 0.175, 0.508);
    drum(unit, flat(i === 2 ? 0xbfe880 : 0xff803d), 0.066, 0.05, 0.267, 0.204, 0.57).rotation.x = PI / 2;
    halo(unit, i === 2 ? 0x83ff82 : 0xff6928, 0.563, 0.322, 0.267, 0.204, 0.627);
    for (const k of [-1, 1]) {
      drum(unit, soot, 0.093, 0.419, 0.193 * k, 0.812, 0.071);
      for (let j = 0; j < 4; j++) drum(unit, patina, 0.132, 0.043, k * 0.193, 0.714 + j * 0.071, 0.071);
    }
    for (let j = 0; j < 2; j++) {
      const d = x + 0.158 * j;
      cable(a, cableColors[(i + j) % 5], j ? 0.034 : 0.054, [
        [d, 2.126 + 0.418 * i, 0.924],
        // The two inner bundles skirt the rear and left edges of the CRT.
        [d - (i === 1 ? 0.436 : 0.059), 1.851 + 0.356 * i, i === 2 ? 0.953 : 1.308],
        [d - (i === 1 ? 0.49 : 0.037), 1.198, i === 2 ? 0.864 : 1.491],
        [d, 0.742 + j * 0.092, 1.556],
        [d + 0.62, 0.502 + j * 0.11, 1.73],
        [-0.481 + j * 0.326, 0.85 + j * 0.129, 1.844],
      ]);
    }
    cable(a, soot, 0.043, [
      [x, 3.092 + 0.417 * i, 0.421],
      [x - 0.162, 4.175, 0.322],
      [x - 0.367, 5.45, 0.212],
    ]);
  }
  for (let i = 0; i < 3; i++) {
    const x = -2.817 + i * 0.98;
    cable(a, i === 0 ? 0x54442d : 0x2c2b1f, 0.017 + i * 0.008, [
      [x, 1.865 + i * 0.508, 0.908],
      [x - 0.113, 1.174, i === 2 ? 0.803 : 1.217],
      [x + 0.306, 0.437 + i * 0.106, 1.716],
      [-0.451, 0.153, 2.353],
      [0.185, 0.656, 2.062],
    ]);
  }
  for (let i = 0; i < 4; i++) {
    const x = 0.763 + 0.421 * i;
    drum(a, i % 2 ? rust : steel, 0.083, 5.167, x, 2.611, 0.048);
    for (const y of [1.337, 4.123]) drum(a, 0x594f3c, 0.124, 0.124, x, y, 0.048);
    cable(a, soot, 0.026, [
      [x, 5.316, 0.343],
      [x + 0.099, 4.301 - i * 0.31, 0.514],
      [x + 0.473, 3.613 - i * 0.463, 0.662],
      [x + 0.721, 4.949, 0.395],
    ]);
  }
  for (const y of [3.362, 4.071])
    cable(a, soot, 0.027, [
      [-3.621, y + 1, 0.111],
      [0.113, y, 0.349],
      [3.468, y + 0.651, 0.149],
      [8.443, y, 0.186],
      [12.331, y + 0.88, 0.157],
    ]);
  // A painted station number catches the light at the end of the gantry.
  const sign = group(a, 2.149, 3.066, 0.617);
  block(sign, 0x333e33, 1.475, 0.789, 0.121);
  const map = bitmap(78, 39, (c, w, h) => {
    rect(c, "#243d36", 0, 0, w, h);
    for (let i = 0; i < 2; i++) {
      rect(c, "#99977b", 1, 1 + i * 36, w - 2, 1);
      rect(c, "#99977b", 1 + i * 75, 1, 1, h - 2);
    }
    pixels(
      c,
      "#e0d7aa",
      [".###..#####", "#...#.....#", "#...#....#.", "#...#...#..", "#...#..#...", "#...#..#...", ".###...#..."],
      6,
      6,
      4,
    );
    rect(c, "#ed8738", 57, 7, 13, 12);
    for (let i = 0; i < 4; i++) rect(c, "#c5c299", 57, 23 + i * 3, i === 3 ? 6 : 14, 1);
  });
  picture(sign, map, 1.446, 0.754, 0, 0, 0.071, true);
  for (let i = 0; i < 5; i++) block(a, 0x6f6c52, 0.931, 0.047, 0.476, 2.324, 5.257 + i * 0.107, 0.302);
}

export function platform(parent) {
  const staticGroup = group(parent);
  rails(staticGroup);
  gantry(staticGroup);
  platformEnds(staticGroup);
  const terminal = consoleUnit(staticGroup);
  batch(staticGroup);
  return { staticGroup, terminal };
}
