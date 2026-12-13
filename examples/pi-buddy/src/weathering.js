import * as T from "three";
import { random } from "./shapes.js";
import { makeSplats } from "./splats.js";
import { consoleFrame } from "./terminal.js";

// Attach the marks in each joint's local frame so turning the head or
// telescoping the torso never leaves a trail of paint in world space.
export function patinateRobot(head, waist, uniforms) {
  const rng = random(1806);
  const crown = makeSplats(head, uniforms);
  const joint = makeSplats(waist, uniforms);
  for (let i = 0; i < 366; i++) {
    const a = rng() * Math.PI * 2;
    const x = Math.sin(a),
      z = Math.cos(a);
    const rim = i < 166;
    const angle = 0.28 + rng() * 1.23;
    const radius = rim ? 0.551 : 0.481 * Math.cos(angle);
    const y = rim ? 0.253 + rng() * 0.011 : 0.294 + 0.207 * Math.sin(angle);
    const scratch = rng() < 0.12;
    const size = scratch ? 0.023 : 0.004 + rng() * 0.007;
    const patina = scratch ? 0xe5bc77 : rng() < 0.18 ? 0x627969 : 0x946537;
    crown.add(
      x * radius,
      y,
      z * radius + (rim ? 0.058 + z * 0.063 : 0),
      z * size,
      0,
      -x * size,
      scratch ? 0.0017 : 0.004,
      0.0016,
      patina,
      0.57 + rng() * 0.51,
      0,
      x,
      rim ? 0.5 : 2.3 * Math.tan(angle),
      z,
    );
    if (i < 175) {
      // Grease collects at the seams between the retracting brass rings.
      joint.add(
        x * 0.244,
        (i % 2 ? 0.078 : -0.06) + rng() * 0.024,
        z * 0.244,
        z * 0.014,
        0.002,
        -x * 0.014,
        0.006,
        0.002,
        0x392714,
        0.7 + rng(),
        0,
        x,
        0,
        z,
      );
    }
  }
  crown.finish();
  joint.finish();
}

// Brush marks follow the grain of the bench and the tilted console frame.
function benchDetails(field) {
  const rng = random(301);
  const { x, z, yaw, deskTop, cupX, cupZ } = consoleFrame;
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  function mark(u, y, v, dx, dz, width, color, value) {
    field.add(
      x + c * u + s * v,
      y,
      z - s * u + c * v,
      c * dx + s * dz,
      0,
      -s * dx + c * dz,
      width,
      0.001,
      color,
      value,
      0,
      0,
      1,
      0,
    );
  }
  for (let i = 0; i < 670; i++) {
    const u = rng() * 2.28 - 1.35,
      v = rng() * 1.957 - 0.74;
    if (Math.abs(u) < 0.822 && v < 1.084) continue;
    mark(
      u,
      deskTop + 0.002,
      v,
      0.016 + rng() * 0.058,
      0.002 * Math.sin(7 * u + 32 * v),
      0.003,
      i % 4 ? 0x573821 : 0xb9834a,
      0.63 + rng() * 0.61,
    );
  }
  for (let i = 0; i < 110; i++) {
    const a = rng() * 5.51,
      r = 0.12 + rng() * 0.012;
    mark(
      cupX + 0.037 + Math.cos(a) * r,
      deskTop + 0.004,
      cupZ + 0.192 + Math.sin(a) * r,
      -0.012 * Math.sin(a),
      0.012 * Math.cos(a),
      0.006,
      0x50311d,
      0.85 + rng() * 0.38,
    );
  }
  for (let i = 0; i < 465; i++) {
    const u = rng() * 1.616 - 0.808,
      v = rng() * 0.79 - 0.64;
    const vent = v < -0.37 && u < -0.04;
    mark(
      u,
      2.447,
      v,
      vent ? 0.002 : 0.008,
      vent ? 0.012 : 0.003,
      0.003,
      vent ? 0x6b573f : 0xc5ae80,
      0.53 + rng() * 0.6,
    );
  }
}

// Seed small patches of faded paint directly on the actual triangles,
// including the instanced equipment boxes. Sample before adding the forest.
export function weathering(station, field) {
  benchDetails(field);
  const rng = random(8001);
  const instance = new T.Matrix4(),
    matrix = new T.Matrix4(),
    color = new T.Color();
  const a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3(),
    n = new T.Vector3();
  const pos = new T.Vector3(),
    tangent = new T.Vector3(),
    side = new T.Vector3();
  station.updateWorldMatrix(true, true);
  station.traverse((node) => {
    if (!node.isMesh || node.material.isMeshBasicMaterial || node.material.map) return;
    const geo = node.geometry;
    const index = geo.index;
    const positions = geo.attributes.position;
    const count = index ? index.count : positions.count;
    for (let part = 0; part < (node.isInstancedMesh ? node.count : 1); part++) {
      if (node.isInstancedMesh) {
        node.getMatrixAt(part, instance);
        node.getColorAt(part, color);
        matrix.multiplyMatrices(node.matrixWorld, instance);
      } else {
        matrix.copy(node.matrixWorld);
        color.copy(node.material.color);
      }
      if (Math.abs(matrix.elements[14]) > 7.8 || matrix.elements[12] < -4.98) continue;
      for (let i = 0; i < count; i += 3) {
        a.fromBufferAttribute(positions, index ? index.getX(i) : i).applyMatrix4(matrix);
        b.fromBufferAttribute(positions, index ? index.getX(i + 1) : i + 1)
          .applyMatrix4(matrix)
          .sub(a);
        c.fromBufferAttribute(positions, index ? index.getX(i + 2) : i + 2)
          .applyMatrix4(matrix)
          .sub(a);
        n.crossVectors(b, c);
        const area = n.length() * 0.5;
        if (area < 0.00001) continue;
        n.normalize();
        if (n.x + n.y * 0.42 + n.z * 0.785 < -0.54) continue;
        tangent.copy(b).normalize();
        side.crossVectors(n, tangent);
        const samples = Math.floor(area * (area > 4 ? 41 : 179) + rng());
        for (let j = 0; j < samples; j++) {
          let u = rng(),
            v = rng();
          if (u + v > 1) {
            u = 1 - u;
            v = 1 - v;
          }
          pos.copy(a).addScaledVector(b, u).addScaledVector(c, v).addScaledVector(n, 0.003);
          if (Math.abs(pos.z) > 6.5 || pos.x < -4.9 || pos.x > 6.16 || pos.y < -0.4 || pos.y > 6.81) continue;
          const s = 0.006 + rng() ** 2 * 0.015;
          const stain = rng();
          const paint = stain < 0.035 ? 0x6c4829 : stain < 0.064 ? 0x475129 : color;
          const t = rng() * 2 - 1;
          field.add(
            pos.x,
            pos.y,
            pos.z,
            s * (tangent.x + t * side.x),
            s * (tangent.y + t * side.y),
            s * (tangent.z + t * side.z),
            s * 0.414,
            0.0017,
            paint,
            0.414 + rng() * 1.157,
            0,
            n.x,
            n.y,
            n.z,
          );
        }
      }
    }
  });
}
