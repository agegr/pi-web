import * as T from "three";
import { random } from "./shapes.js";

// Seed small patches of faded paint directly on the actual triangles,
// including the instanced equipment boxes. Sample before adding the forest.
export function weathering(station, field) {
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
