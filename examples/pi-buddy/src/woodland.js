import * as T from "three";
import { bitmap, cable, random } from "./shapes.js";

// A perforated canopy above the camera casts the same moving pattern of
// light over the station and vegetation. No background image is needed.
export function canopy(world) {
  const rng = random(526);
  const map = bitmap(768, 768, (c) => {
    c.clearRect(0, 0, 768, 768);
    c.fillStyle = "#fff";
    // At a height of eight the light has traveled (+6.4,-4.8) from the ground.
    for (let i = 0; i < 954; i++) {
      const x = rng() * 768,
        y = rng() * 768;
      const u = (x - 384) / 32,
        v = (y - 384) / 32;
      const lane = Math.abs(u - 1.36 - 0.021 * v + 0.591 * Math.sin(v * 1.47 + 0.3));
      if (lane < 1.254 && Math.abs(v) < 5.9 && rng() < 0.922) continue;
      if (Math.hypot(u + 2.261, v - 1.262) < 1.05 && rng() < 0.82) continue;
      if (u > 3.65 && rng() < 0.28) continue;
      const size = 0.36 + rng() * 0.68;
      for (let j = 0; j < 33; j++) {
        const a = rng() * 6.283,
          r = rng() * 42 * size;
        c.beginPath();
        c.ellipse(x + Math.cos(a) * r, y + Math.sin(a) * r, 2 + rng() * 9 * size, 1 + rng() * 5 * size, a, 0, 6.283);
        c.fill();
      }
    }
  });
  map.generateMipmaps = true;
  map.minFilter = T.LinearMipmapLinearFilter;
  const sheet = new T.Mesh(
    new T.PlaneGeometry(24, 24),
    new T.MeshBasicMaterial({ map, alphaTest: 0.5, side: T.DoubleSide, colorWrite: false, depthWrite: false }),
  );
  sheet.position.set(6.4, 8, -4.8);
  sheet.rotation.x = -Math.PI / 2;
  sheet.castShadow = true;
  world.add(sheet);
  return sheet;
}

const leafColors = [0x698242, 0x4a683b, 0x49663a, 0x334e31, 0x799046, 0x547044, 0x819146];
const bladeColors = [0x788449, 0xa29764, 0x989052, 0xb9ad71, 0x737c3f, 0x586c3d, 0x485933];

export function woodland(station, field) {
  const rng = random(394985);
  const signed = () => rng() * 2 - 1;
  const pick = (list) => list[Math.floor(rng() * list.length)];
  function spray(x, y, z, scale, amount = 64, bend = 0.022) {
    for (let i = 0; i < amount; i++) {
      const a = rng() * 6.283;
      const h = signed(),
        r = Math.sqrt(1 - h * h) * Math.sqrt(rng());
      const cx = Math.cos(a) * r,
        cz = Math.sin(a) * r;
      const d = (0.047 + rng() * 0.059) * Math.min(scale + 0.38, 1.44);
      field.add(
        x + cx * scale,
        y + h * scale * 0.59,
        z + cz * scale,
        d * (cx + signed() * 0.43),
        d * (0.354 * h - 0.18 + signed() * 0.5),
        d * (cz + signed() * 0.43),
        d * 0.442,
        d * 0.19,
        pick(leafColors),
        (0.71 + h * 0.43) * (0.45 + rng()),
        bend,
        cx + signed() * 0.64,
        0.72 + rng(),
        cz + signed() * 0.657,
      );
    }
  }
  // Vines rooted on the gantry, with distinct trailing tendrils.
  for (let i = 0; i < 37; i++) {
    const z = -3.981 + 8.153 * rng(),
      x = -1.825 + signed() * 0.447;
    const y = 5.484 + signed() * 0.295;
    const length = (0.937 + rng() ** 2 * 2.154) * (z < -0.5 && z > -3.05 ? 0.529 : 1);
    const points = [];
    for (let j = 0; j <= 6; j++)
      points.push([x + Math.cos(j * 1.54 + i) * 0.085, y - (j * length) / 6, z + Math.sin(j * 1.38 + i) * 0.074]);
    cable(station, 0x304225, 0.012, points);
    for (let j = 0; j < length * 23; j++) {
      const u = rng();
      const a = 6.283 * rng(),
        r = 0.058 + rng() * 0.08;
      field.add(
        x + 0.078 * Math.cos(u * 9 + i) + r * Math.cos(a),
        y - length * u,
        z + 0.078 * Math.sin(u * 8 + i) + r * Math.sin(a),
        r * 0.41 * Math.cos(a),
        -0.043,
        r * 0.41 * Math.sin(a),
        0.034,
        0.012,
        pick(leafColors),
        0.72 + rng() * 0.625,
        0.031 * u,
        0.74,
        0.93,
        0.5 + signed(),
      );
    }
    spray(x, y - 0.018, z, 0.521, 139);
    if (i % 2 === 0) spray(x, y - length * 0.59, z, 0.278, 46);
  }
  for (let i = 0; i < 51; i++) {
    const z = signed() * 5.824;
    const y = 5.436 + rng() * 0.919;
    spray(-1.963 + signed() * 1.4, y, z, 0.63 + rng() * 0.593, 195, 0.047);
  }

  // Silhouettes beyond the retaining wall and bushes at its foot.
  for (let i = 0; i < 43; i++) {
    const z = signed() * 12;
    const x = -6.48 - rng() * 3.42;
    const h = 6.11 + rng() * 6.4;
    const dx = signed() * 1.416;
    cable(station, 0x27332b, 0.149 + rng() * 0.26, [
      [x, -0.4, z],
      [x + dx * 0.45, 3, z],
      [x + dx, h, z + signed()],
    ]);
    spray(x + dx, h * 0.62, z, 1.488, 155);
    spray(x + dx, h, z, 2.213, 186);
  }
  for (let i = 0; i < 56; i++) {
    const z = signed() * 10;
    const x = -4.13 + rng() * 0.733;
    spray(x, 0.419 + rng() * 1.242, z, 0.871, 142);
    spray(x - 0.564, 3.415 + rng() * 2.259, z, 1.082, 122);
  }

  // Ivy hanging down over the old switch boxes.
  for (let i = 0; i < 51; i++) {
    const z = 1.155 + rng() * 2.12;
    const u = (z - 1.141) / 1.85;
    spray(-1.394 + signed() * 0.209, 3.836 + signed() * 0.33 - u * 0.795, z, 0.068 + rng() * 0.26, 36);
  }
  for (let i = 0; i < 14; i++) spray(-1.3 + signed() * 0.094, 1.926 + rng() * 1.6, 2.52 + signed() * 0.215, 0.19, 24);
  // Clumps of meadow grass and small golden seed heads. Separate the path
  // from the verge so the robot can walk all the way up to the keyboard.
  for (let i = 0; i < 4906; i++) {
    const x = -3.8 + rng() * 10.6,
      z = signed() * 9.37;
    const rail = x > 2.69;
    const path = Math.max(Math.abs(z - 0.584) - 1.033, Math.abs(x - 0.782) - 1.135);
    const clear = Math.max(0, Math.min(1, path * 1.77 + rng() * 0.6));
    if (!rail && (clear === 0 || (x < -1.66 && Math.abs(z) < 3.68))) continue;
    const y = rail ? -0.372 : 0.021;
    const fieldHeight = 0.634 + 0.249 * Math.sin(z * 4 + x * 1.3) + 0.127 * Math.sin(z * 2 - x * 2.493);
    const cut = x > 1.5 && Math.abs(z + 0.346) < 0.83 ? 0.183 : 1;
    const trimmed = x < 1.16 && z > 1.43 && z < 2.76 ? 0.095 : 1;
    const h = trimmed * (rail ? 0.28 : cut) * clear * (0.093 + rng() ** 0.7 * fieldHeight);
    if (rail && (Math.abs(x - 3.421) < 0.145 || Math.abs(x - 4.912) < 0.145 || rng() < 0.51)) continue;
    // Leave an uneven strip of stone visible along the platform lip.
    // Still draw the random values so the rest of the meadow stays put.
    const onLip = !rail && x > 2.29 + 0.13 * Math.sin(z * 3.1);
    const plant = onLip ? () => {} : field.add;
    const count = 5 + Math.floor(rng() * 6);
    for (let k = 0; k < count; k++) {
      const xx = x + signed() * 0.173,
        zz = z + signed() * 0.173;
      const length = h * (0.437 + rng() * 0.741);
      const dx = signed() * length * 0.253,
        dz = length * (signed() * 0.283 + 0.164);
      const thickness = 0.0056 + rng() * 0.009;
      const wind = length * 0.068;
      plant(
        xx + dx * 0.5,
        y + length * 0.46,
        zz + dz * 0.5,
        dx * 0.43,
        length * 0.333,
        dz * 0.407,
        thickness,
        thickness * 0.8,
        pick(bladeColors),
        0.507 + rng() * 0.813,
        wind,
        0.4 + signed(),
        0.523 + rng(),
        0.38 + signed(),
      );
      if (k === 0 && length > 0.3 && rng() < 0.6) {
        plant(
          xx + dx,
          y + length,
          zz + dz,
          dx * 0.088,
          0.055,
          dz * 0.129,
          0.016,
          0.016,
          rng() < 0.83 ? 0xd5b67a : 0xe1d5b1,
          0.885,
          wind * 1.5,
        );
      }
    }
    // Low mounds of moss give the ground a second scale of detail.
    plant(x, y, z, 0.15, 0, signed() * 0.11, 0.091, 0.027, 0x536234, 0.36 + rng() * 0.53);
  }
  for (let i = 0; i < 49; i++) {
    const z = (rng() < 0.55 ? -1 : 1) * (1.806 + rng() * 4.691);
    const x = -1.127 + 3.6 * rng();
    if (z > 1.54 && x > -0.37 && z < 3.28) continue;
    spray(x, 0.244 + rng() * 0.51, z, 0.315 + rng() * 0.463, 105);
  }
  for (let i = 0; i < 22; i++) spray(-1.524 + rng() * 1.071, 0.22 + rng() * 0.311, 2.004 + 1.787 * rng(), 0.419, 94);
}
