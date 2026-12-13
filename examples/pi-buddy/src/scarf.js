import * as T from "three";
import { bitmap, mesh, random, rect } from "./shapes.js";
import { makeSplats } from "./splats.js";

function woven() {
  const rng = random(441);
  const map = bitmap(128, 48, (c, w, h) => {
    rect(c, "#ad3920", 0, 0, w, h);
    for (let i = 0; i < 3; i++) rect(c, i === 1 ? "#f0b460" : "#532515", 104 + i * 5, 0, 2, h);
    for (let i = 0; i < w; i += 3) rect(c, "#fba06a16", i, 0, 1, h);
    for (let y = 1; y < h; y += 3) rect(c, "#2b140e30", 0, y, w, 1);
    for (let j = 0; j < 1350; j++) rect(c, rng() < 0.6 ? "#220f0e48" : "#ffce953f", rng() * w, rng() * h, 3, 1);
  });
  map.magFilter = map.minFilter = T.LinearFilter;
  return new T.MeshLambertMaterial({ map, side: T.DoubleSide, emissive: 0x460c04 });
}

// A ring of rumpled cloth covers the neck and sits under the lower jaw.
function wrap(parent, material) {
  const cloth = new T.CylinderGeometry(1, 1, 1, 40, 8, true);
  const p = cloth.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getX(i), p.getZ(i)),
      y = p.getY(i);
    const r = 0.329 + 0.018 * Math.sin(12 * y + a) + 0.019 * Math.cos(a * 2 + 3 * y);
    p.setXYZ(
      i,
      r * Math.sin(a),
      0.177 + 0.182 * y - 0.059 * Math.cos(a - 0.34) + 0.023 * Math.sin(a * 3 + y * 2),
      r * Math.cos(a),
    );
  }
  cloth.computeVertexNormals();
  mesh(parent, cloth, material);
  mesh(parent, new T.SphereGeometry(1, 12, 8), material, 0.306, 0.174, -0.105).scale.set(0.137, 0.119, 0.125);
}

// Integrate equal-length strips from the knot outwards. The free end
// follows a gust later than the knot and rolls along the length of the weave.
function tail(parent, material, short, uniforms) {
  const segments = 16,
    rows = 4;
  const cloth = new T.PlaneGeometry(1, 1, segments, rows);
  const p = cloth.attributes.position;
  const strip = mesh(parent, cloth, material);
  strip.frustumCulled = false;
  const step = (short ? 0.684 : 1.074) / segments;
  // Frayed threads follow the moving hem. Interpolate their roots along
  // the cloth edges and stream only these small position buffers.
  const rng = random(short ? 710 : 711);
  const fibers = makeSplats(parent, uniforms);
  const roots = [];
  for (let i = 0; i < 74; i++) {
    const tip = i < 32;
    const side = i % 2 ? 1 : -1;
    const start = tip
      ? segments + Math.floor(rng() * rows) * (segments + 1)
      : (side > 0 ? 0 : rows * (segments + 1)) + Math.floor(rng() * segments);
    roots.push({ start, end: start + (tip ? segments + 1 : 1), u: rng() });
    fibers.add(
      0,
      0,
      0,
      0.007 + rng() * 0.011,
      tip ? 0.003 : side * 0.009,
      -0.01,
      0.0023,
      0.0015,
      i % 5 ? 0x9b311b : 0xe1945f,
      0.81,
      0,
      0.3,
      0.7,
      1,
    );
  }
  const centers = fibers.finish().geometry.attributes.center;
  centers.setUsage(T.DynamicDrawUsage);
  return function animate(t, walk, wind, turn, tug) {
    let x = 0.321,
      y = 0.177,
      z = -0.123;
    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      const phase = 3.81 * t - u * 5.24 + (short ? 1.53 : 0);
      const roll = 0.39 + 0.72 * Math.sin(phase * 0.62);
      const breeze = 0.328 * Math.sin(phase) + 0.365 * wind + 0.241 * walk;
      const slope = -0.288 - 0.718 * u + breeze - (short ? 0.534 : 0) + (short ? 0.53 : 0.91) * tug * (0.65 + u);
      const angle = 0.637 + 0.895 * turn + 0.284 * Math.sin(t * 1.334 - u * 4) + 0.431 * walk + (short ? 0.286 : 0);
      if (i) {
        const horizontal = step * Math.cos(slope);
        x += horizontal * Math.cos(angle);
        y += step * Math.sin(slope);
        z -= horizontal * Math.sin(angle);
      }
      for (let j = 0; j <= rows; j++) {
        const v = j / rows - 0.5;
        const w = (short ? 0.124 : 0.19) * v;
        const fold = w * Math.sin(roll) + 0.019 * Math.sin(9 * v + phase);
        const notch = i === segments ? 0.084 * Math.abs(v) : 0;
        p.setXYZ(
          j * (segments + 1) + i,
          x + fold * Math.sin(angle) + notch,
          y - w * Math.cos(roll),
          z + fold * Math.cos(angle) - notch,
        );
      }
    }
    p.needsUpdate = true;
    roots.forEach(({ start, end, u }, i) => {
      centers.setXYZ(
        i,
        T.MathUtils.lerp(p.getX(start), p.getX(end), u),
        T.MathUtils.lerp(p.getY(start), p.getY(end), u),
        T.MathUtils.lerp(p.getZ(start), p.getZ(end), u),
      );
    });
    centers.needsUpdate = true;
    cloth.computeVertexNormals();
  };
}

export function scarf(collar, uniforms) {
  const material = woven();
  wrap(collar, material);
  const ends = [tail(collar, material, false, uniforms), tail(collar, material, true, uniforms)];
  return (time, walk, turn, tug) => {
    const wind = 0.57 + 0.61 * Math.sin(time * 1.31) + 0.26 * Math.sin(time * 2.53);
    for (const end of ends) end(time, walk, wind, turn, tug);
  };
}
