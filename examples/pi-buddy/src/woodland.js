import * as T from "three";
import { batch, bitmap, block, cable, group, random } from "./shapes.js";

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
    const seat = z < -4.47 && z > -7.84 && x > -0.02 && x < 1.83 ? 0.212 : 1;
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
      const wildLength = h * (0.437 + rng() * 0.741);
      const length = wildLength * seat;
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
      if (k === 0 && wildLength > 0.3 && rng() < 0.6) {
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
    if (z < -4.3 && x > -0.65) continue;
    spray(x, 0.244 + rng() * 0.51, z, 0.315 + rng() * 0.463, 105);
  }
  for (let i = 0; i < 22; i++) spray(-1.524 + rng() * 1.071, 0.22 + rng() * 0.311, 2.004 + 1.787 * rng(), 0.419, 94);

  // Wrap the tree line behind the clock and down the far end of the wall.
  for (let i = 0; i < 32; i++) {
    const x = i < 16 ? -5.82 - rng() * 3 : -3.87 + rng() * 5.63;
    const z = i < 16 ? 8 + rng() * 13 : -10.26 - rng() * 4.77;
    const h = 8.1 + 6 * rng();
    const lean = signed() * 1.3;
    cable(station, 0x1c2c26, 0.096 + 0.237 * rng(), [
      [x, -0.45, z],
      [x + lean * 0.36, 5, z],
      [x + lean, h, z],
    ]);
    spray(x + lean, h * 0.68, z, 1.746, 124);
    spray(x + lean, h, z, 2.33, 147);
  }
  for (let i = 0; i < 76; i++) {
    const z = (i % 2 ? 1 : -1) * (5.64 + rng() * 14.6);
    const upper = i % 3 === 0;
    spray(-4.09 + rng() * 1.97, (upper ? 3.49 : 0.37) + rng() * 1.83, z, 0.93 + rng() * 0.624, 128);
  }
  // Low undergrowth hides the roots on the forest side of the wall.
  for (let i = 0; i < 67; i++) {
    const x = -5.74 - rng() * 7.59,
      z = 5.26 + rng() * 18.63;
    spray(x, 0.69 + rng() * 2.72, z, 1.689, 96);
    spray(x, 0.17, z, 1.347, 75);
  }
  embankment(station, field);
}

// The ground beyond the ballast is visible mainly in the wide shot. Use
// a low, irregular bank under the taller plants instead of tiling the meadow.
function embankment(station, field) {
  const rng = random(97302);
  const signed = () => rng() * 2 - 1;
  const moss = [0x394f32, 0x485837, 0x253e30, 0x2a4330, 0x425936];
  const heath = new T.PlaneGeometry(18, 48, 48, 112);
  heath.rotateX(-Math.PI / 2);
  heath.translate(14.62, 0, 0);
  const vertices = heath.attributes.position;
  const colors = new T.Float32BufferAttribute(vertices.count * 3, 3);
  const color = new T.Color();
  const height = (x, z) =>
    -0.43 +
    T.MathUtils.smoothstep(x, 5.62, 9.6) *
      (0.43 + 0.128 * Math.sin(z * 2.71 - x) + 0.207 * Math.sin(x * 1.4 + z * 0.56));
  for (let i = 0; i < vertices.count; i++) {
    const x = vertices.getX(i),
      z = vertices.getZ(i);
    vertices.setY(i, height(x, z) + signed() * 0.071);
    color.set(moss[i % moss.length]).multiplyScalar(0.097 + rng() * 0.227);
    colors.setXYZ(i, color.r, color.g, color.b);
  }
  heath.setAttribute("color", colors);
  heath.computeVertexNormals();
  const bank = new T.Mesh(heath, new T.MeshLambertMaterial({ vertexColors: true }));
  bank.receiveShadow = true;
  station.add(bank);

  // A broken post-and-wire fence runs parallel to the outer rail.
  const fence = group(station);
  for (let i = -7; i <= 8; i++) {
    const z = i * 2.74 + 0.515;
    if (i === 3 || i === -4) continue;
    const x = 7.21;
    const h = 0.921 + signed() * 0.078;
    block(fence, 0x403327, 0.159, h + 0.18, 0.174, x, (h - 0.18) / 2 - 0.27, z).rotation.x = signed() * 0.069;
    block(fence, 0x272c26, 0.173, 0.073, 0.19, x, h - 0.37, z);
    if (i === 2 || i === -5 || i === 8) continue;
    for (const y of [0.128, 0.42]) {
      cable(fence, 0x26241d, 0.016, [
        [x, y, z],
        [x, y - 0.146 - 0.064 * rng(), z + 1.37],
        [x, y, z + 2.74],
      ]);
    }
  }
  batch(fence);

  // Broad sprays closer to the lens read as fern fronds, with dark moss
  // between them. Fall off to coarser foliage outside the original garden.
  for (let i = 0; i < 2860; i++) {
    const near = i < 1540;
    const x = near ? 5.81 + 13.7 * rng() ** 1.85 : -4.72 + rng() * 6.9;
    const z = near ? signed() * 18.2 : (i % 2 ? 1 : -1) * (8.23 + rng() * 16.7);
    const y = near ? height(x, z) : 0.02;
    const h =
      (0.23 + 0.269 * rng() + 0.164 * Math.sin(x * 3 + z * 1.47)) *
      (near ? 0.35 + 0.57 * T.MathUtils.smoothstep(x, 5.86, 7.9) : 1.29);
    const tint = moss[i % moss.length];
    const tintScale = near
      ? (0.31 + rng() * 0.31) * (1 - 0.6 * T.MathUtils.smoothstep(x, 7, 10))
      : (0.416 + rng() * 0.35) * (1 - 0.64 * T.MathUtils.smoothstep(Math.abs(z), 10, 15));
    field.add(x, y, z, 0.34, 0, signed() * 0.17, 0.245, h * 0.297, tint, tintScale);
    for (let j = 0; j < 7; j++) {
      const a = j * 2.4 + rng() * 0.6;
      const dx = Math.cos(a) * h * 0.61,
        dz = Math.sin(a) * h * 0.61;
      const dy = h * (0.18 + rng() * 0.485);
      field.add(
        x + dx,
        y + dy,
        z + dz,
        dx * 0.62,
        dy * 0.68,
        dz * 0.62,
        0.023 + rng() * 0.063,
        0.025,
        j % 4 ? tint : 0x88944a,
        tintScale,
        0.024,
        dx,
        0.67,
        dz,
      );
    }
  }
}
