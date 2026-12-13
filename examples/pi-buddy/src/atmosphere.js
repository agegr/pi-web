import * as T from "three";
import { PI, bitmap, block, cable, drum, flat, group, halo, light, mesh, random } from "./shapes.js";

// A porcelain socket, a turned enamel shade and a wire guard on the gantry.
export function workLight(world) {
  const iron = 0x302c21,
    brass = 0x916339;
  const lamp = group(world, -0.76, 3.58, 1.61);
  block(lamp, iron, 0.091, 1.19, 0.096, -1.38, 1.08, 0);
  block(lamp, iron, 1.52, 0.065, 0.076, -0.679, 1.12, 0);
  cable(lamp, brass, 0.022, [
    [-1.38, 0.52, 0],
    [-0.68, 0.92, 0],
    [-0.47, 1.12, 0],
  ]);
  cable(lamp, 0x181c18, 0.017, [
    [-1.39, 1.24, 0],
    [-0.31, 1.24, 0],
    [0, 1.15, 0],
    [0, 0.89, 0],
    [0, 0.31, 0],
  ]);
  drum(lamp, brass, 0.069, 0.13, 0, 0.337, 0, 8);
  drum(lamp, iron, 0.099, 0.147, 0, 0.239, 0);
  drum(lamp, brass, 0.105, 0.026, 0, 0.218, 0);
  const shell = [
    [0.337, 0],
    [0.329, 0.036],
    [0.18, 0.105],
    [0.163, 0.156],
    [0.109, 0.192],
    [0, 0.192],
  ];
  mesh(
    lamp,
    new T.LatheGeometry(
      shell.map(([r, y]) => new T.Vector2(r, y)),
      32,
    ),
    0x395248,
  );
  const lining = new T.MeshLambertMaterial({ color: 0xead8a8 });
  drum(lamp, lining, 0.322, 0.024, 0, 0, 0, 32);
  mesh(lamp, new T.TorusGeometry(0.333, 0.014, 6, 32), brass).rotation.x = PI / 2;
  const glass = flat(0xffedbd);
  mesh(lamp, new T.SphereGeometry(0.109, 16, 12), glass, 0, -0.098, 0).scale.y = 1.19;
  for (let i = 0; i < 3; i++) {
    const guard = group(lamp);
    guard.rotation.y = (i * PI) / 3;
    cable(guard, brass, 0.008, [
      [-0.149, 0, 0],
      [-0.132, -0.201, 0],
      [0, -0.259, 0],
      [0.132, -0.201, 0],
      [0.149, 0, 0],
    ]);
  }
  const glow = halo(lamp, 0xff922e, 2.02, 0.71, 0, -0.155, 0);
  const bulb = light(lamp, 0xffa44f, 5.9, 4.82, 0, -0.258, 0);
  return (day) => {
    glass.color.set(day ? 0xb4a880 : 0xfff7c7);
    lining.emissive.set(day ? 0 : 0xffac49);
    glow.visible = !day;
    bulb.intensity = day ? 0 : 5.9;
  };
}

// A short-lived warm reflection in sunlight, a longer silver one by moonlight.
export function railLight(world) {
  const map = bitmap(16, 256, (c) => {
    const gradient = c.createLinearGradient(0, 0, 0, 256);
    for (const [stop, alpha] of [
      [0, 0],
      [0.4, 0.3],
      [0.49, 0.96],
      [0.54, 0.79],
      [1, 0],
    ]) {
      gradient.addColorStop(stop, `rgba(255,255,255,${alpha})`);
    }
    c.fillStyle = gradient;
    c.fillRect(0, 0, 16, 256);
  });
  const bands = [3.421, 4.912].map((x) => {
    const paint = new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false, blending: T.AdditiveBlending });
    const band = mesh(world, new T.PlaneGeometry(0.083, 3.65), paint, x - 0.016, -0.032, 0);
    band.rotation.x = -PI / 2;
    return band;
  });
  return (t, day) => {
    for (const [i, band] of bands.entries()) {
      const u = ((t + 19.4 - i * 0.64) % 23) / 6;
      band.visible = !day || u <= 1;
      if (!band.visible) continue;
      band.position.z = day ? 8 - 13 * u : 2.55 - i * 0.94 + 0.73 * Math.sin(t * 0.41);
      band.material.color.set(day ? 0xffdc88 : 0x77baff);
      band.material.opacity = day ? 0.95 * Math.sin(PI * u) : 0.58;
    }
  };
}

export function fireflies(world) {
  const rng = random(950);
  const map = bitmap(64, 64, (c) => {
    const gradient = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "#fffedb");
    gradient.addColorStop(0.07, "#fbffc0");
    gradient.addColorStop(0.11, "#cdff60a0");
    gradient.addColorStop(0.27, "#beff551f");
    gradient.addColorStop(1, "#b6ed3e00");
    c.fillStyle = gradient;
    c.fillRect(0, 0, 64, 64);
  });
  map.minFilter = map.magFilter = T.LinearFilter;
  const bugs = Array.from({ length: 22 }, (_, i) => ({
    x: (i % 3 ? 1.55 : -0.63) + (rng() - 0.5) * 1.93,
    y: 0.4 + rng() ** 2 * 1.36,
    z: (i % 2 ? -1 : 1) * (1.71 + rng() * 3.2),
    phase: rng() * PI * 2,
    speed: 0.59 + rng() * 0.46,
  }));
  const position = new T.Float32BufferAttribute(bugs.length * 3, 3);
  const color = new T.Float32BufferAttribute(bugs.length * 3, 3);
  const dots = new T.Points(
    new T.BufferGeometry().setAttribute("position", position).setAttribute("color", color),
    new T.PointsMaterial({
      map,
      vertexColors: true,
      transparent: true,
      sizeAttenuation: false,
      depthWrite: false,
      blending: T.AdditiveBlending,
    }),
  );
  dots.frustumCulled = false;
  world.add(dots);
  return (t, day, pixel) => {
    dots.visible = !day;
    if (day) return;
    dots.material.size = T.MathUtils.clamp(0.34 / pixel, 15, 46);
    bugs.forEach((bug, i) => {
      const u = t * bug.speed + bug.phase;
      position.setXYZ(
        i,
        bug.x + 0.38 * Math.sin(u),
        bug.y + 0.16 * Math.sin(1.7 * u) + 0.055 * Math.cos(4 * u),
        bug.z + 0.41 * Math.cos(0.72 * u),
      );
      const intensity = 0.026 + 1.43 * (0.5 + 0.5 * Math.cos(2.45 * u)) ** 3;
      color.setXYZ(i, intensity, intensity, intensity * 0.53);
    });
    position.needsUpdate = color.needsUpdate = true;
  };
}

// Two small silhouettes cross the gap beyond the signal, then disappear
// behind the gantry. A wing flexes last at its tip.
export function passingBirds(world) {
  const birds = [0, 1].map(() => {
    const g = new T.BufferGeometry();
    const vertices = new T.Float32BufferAttribute(11 * 3, 3);
    g.setAttribute("position", vertices);
    g.setIndex([0, 1, 2, 2, 1, 3, 1, 5, 4, 4, 5, 6, 6, 5, 7, 2, 8, 4, 4, 8, 9, 9, 8, 10]);
    vertices.setXYZ(0, 0, 0, 0.135);
    vertices.setXYZ(1, 0.034, 0.016, 0);
    vertices.setXYZ(2, -0.034, 0.016, 0);
    vertices.setXYZ(3, 0, -0.008, -0.174);
    vertices.setXYZ(4, 0, 0, -0.063);
    const shape = mesh(world, g, new T.MeshBasicMaterial({ color: 0x152524, side: T.DoubleSide, fog: false }));
    shape.frustumCulled = false;
    return shape;
  });
  return (t, day) => {
    birds.forEach((bird, i) => {
      const u = (t % 47) - 5.4 - 0.57 * i;
      bird.visible = day && u > 0 && u < 5.8;
      if (!bird.visible) return;
      bird.position.set(-1.37 - 0.36 * i, 2.56 + 0.14 * i + 0.17 * u + 0.13 * Math.sin(u * 1.66), -8.49 + u * 1.21);
      bird.rotation.z = 0.32 * Math.sin(u * 1.82);
      bird.scale.setScalar(
        (1 - 0.22 * i) * T.MathUtils.smoothstep(u, 0, 0.8) * (1 - T.MathUtils.smoothstep(u, 4.3, 5.8)),
      );
      const phase = u * 14 + i;
      const wing = bird.geometry.attributes.position;
      for (const s of [-1, 1]) {
        const j = s > 0 ? 5 : 8;
        const elbow = 0.073 * Math.sin(phase) + 0.037;
        wing.setXYZ(j, 0.151 * s, elbow, 0.028);
        wing.setXYZ(j + 1, 0.168 * s, elbow - 0.017, -0.078);
        wing.setXYZ(j + 2, 0.347 * s, 0.176 * Math.sin(phase - 0.63) + 0.049, -0.109);
      }
      wing.needsUpdate = true;
    });
  };
}
