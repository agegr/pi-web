import * as T from "three";
import { PI, bitmap, cable, group, mesh, random } from "./shapes.js";

// A changing angle on the whole hanging loop keeps its cut end free
// while its upper end stays pinned to the gantry.
function looseWires(world) {
  const links = [];
  for (let i = 0; i < 3; i++) {
    const pivot = group(world, -1.774, 5.145, -2.838 - i * 0.263);
    const h = 1.786 + i * 0.36;
    cable(pivot, 0x201f19, 0.021, [
      [0, 0, 0],
      [0.09, -0.475, 0.091],
      [0.142, -h * 0.62, 0.005],
      [0.231, -h, -0.133],
    ]);
    cable(pivot, 0x885331, 0.012, [
      [0.231, -h, -0.133],
      [0.235, -h - 0.043, -0.138],
      [0.257, -h - 0.095, -0.132],
    ]);
    links.push(pivot);
  }
  return (t) =>
    links.forEach((link, i) => {
      const gust = T.MathUtils.smoothstep(Math.cos(t * 0.69 - 1.1 - i * 0.104), 0.59, 1);
      link.rotation.x = 0.037 * Math.sin(t * 1.31 + i) + 0.089 * gust + 0.017 * Math.sin(t * 2.53 - i);
      link.rotation.z = 0.014 * Math.sin(1.53 * t - i) + 0.028 * gust;
    });
}

export function meadow(field) {
  const rng = random(1717);
  for (const [cx, cz] of [
    [1.17, 3.451],
    [2.14, 2.491],
    [2.309, -1.671],
    [1.39, -2.88],
    [-0.07, 3.793],
    [0.194, -1.595],
    [3.071, -2.15],
  ]) {
    for (let i = 0; i < 11; i++) {
      const x = cx + 0.802 * (rng() - 0.5),
        z = cz + 1.148 * (rng() - 0.5);
      const h = 0.28 + rng() * 0.445;
      const y = x > 2.7 ? -0.359 : 0.014;
      const bend = 0.051 * rng();
      field.add(x, y + h / 2, z + bend, 0, h * 0.36, bend, 0.007, 0.006, 0x88924a, 0.86, 0.023);
      const size = 0.012 + 0.014 * rng();
      if (i % 7 === 0) {
        // Loose, round seed heads.
        for (let j = 0; j < 32; j++) {
          const a = PI * 2 * rng(),
            v = rng() * 2 - 1,
            r = Math.sqrt(1 - v * v);
          field.add(
            x + 0.064 * Math.sin(a) * r,
            y + h + v * 0.064,
            z + 2 * bend + 0.064 * Math.cos(a) * r,
            0,
            0.013,
            0.009,
            0.009,
            0.008,
            0xeae0c1,
            0.97,
            0.042,
          );
        }
      } else {
        for (let j = 0; j < 6; j++) {
          const a = (PI * j) / 3;
          const dx = Math.sin(a) * size,
            dz = Math.cos(a) * size;
          field.add(
            x + 1.264 * dx,
            y + h,
            z + 2 * bend + 1.264 * dz,
            dx,
            0.005,
            dz,
            0.011,
            0.009,
            i % 4 ? 0xfff0c8 : 0xf3ba44,
            1.16,
            0.042,
          );
        }
        field.add(x, y + h + 0.014, z + 2 * bend, 0, 0.015, 0, 0.015, 0.013, 0xeaa347, 1.21, 0.042);
      }
    }
  }
}

function fallingLeaves(world) {
  const rng = random(931);
  const geom = new T.BufferGeometry();
  geom.setAttribute(
    "position",
    new T.Float32BufferAttribute([-1, 0, 0, 0, 0.203, 0.54, 0, 0, 0, 0, 0.203, -0.54, 1.4, 0.43, 0], 3),
  );
  geom.setIndex([0, 1, 2, 0, 2, 3, 2, 1, 4, 2, 4, 3]);
  geom.computeVertexNormals();
  const colors = [0xb18631, 0xbb7324, 0xc29644, 0x6f552a, 0x9e913c];
  const count = 94,
    airborne = 9;
  const leaves = new T.InstancedMesh(geom, new T.MeshLambertMaterial({ side: T.DoubleSide }), count);
  const pivot = new T.Object3D();
  const falling = [];
  for (let i = 0; i < count; i++) {
    const x = 0.037 + rng() * 2.57,
      z = rng() * 8 - 4;
    const scale = 0.043 + rng() * 0.066;
    leaves.setColorAt(i, new T.Color(colors[i % colors.length]));
    if (i < airborne) falling.push({ x, z, scale, phase: i / airborne, speed: 0.064 + rng() * 0.052 });
    pivot.position.set(x, 0.02, z);
    pivot.rotation.y = PI * 2 * rng();
    pivot.scale.setScalar(scale);

    pivot.updateMatrix();
    leaves.setMatrixAt(i, pivot.matrix);
  }
  world.add(leaves);
  leaves.frustumCulled = false;
  leaves.receiveShadow = true;
  return (t) => {
    falling.forEach(({ x, z, scale, speed, phase }, i) => {
      const u = (phase + t * speed) % 1;
      const sweep = t * 2.843 + i;
      const angle = t * 1.043 + i;
      pivot.position.set(
        x + 0.46 * Math.cos(angle),
        6.23 - 6.135 * u + 0.149 * Math.sin(sweep),
        z + 1.8 - u * 3.6 + 0.38 * Math.sin(angle),
      );
      pivot.rotation.set(sweep, angle, 0.676 * Math.cos(sweep));
      pivot.scale.setScalar(scale * (1 - T.MathUtils.smoothstep(u, 0.934, 1)));

      pivot.updateMatrix();
      leaves.setMatrixAt(i, pivot.matrix);
    });
    leaves.instanceMatrix.needsUpdate = true;
  };
}

// A few drifting seeds lift off the flowers on the first pass of the claw.
function seedFluff(world, brush) {
  const map = bitmap(32, 32, (c) => {
    c.strokeStyle = "#ffeabe";
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(10, 29);
    c.lineTo(16, 12);
    for (let i = -3; i <= 3; i++) {
      c.moveTo(16, 12);
      c.lineTo(16 + i * 4, 2 + i * i);
    }
    c.stroke();
  });
  const positions = new T.BufferAttribute(new Float32Array(9 * 3), 3);
  const seeds = new T.Points(
    new T.BufferGeometry().setAttribute("position", positions),
    new T.PointsMaterial({ map, size: 8, sizeAttenuation: false, transparent: true, depthWrite: false }),
  );
  world.add(seeds);
  seeds.frustumCulled = false;
  let start = -10;
  return (t) => {
    if (t - start > 6 && brush.y < 0.4 && brush.x < 1.54) {
      start = t;
      seeds.position.copy(brush);
    }
    const age = t - start;
    seeds.visible = age < 5;
    if (!seeds.visible) return;
    seeds.material.opacity = 0.87 * (1 - T.MathUtils.smoothstep(age, 3.1, 5));
    for (let i = 0; i < positions.count; i++) {
      const u = Math.max(0, age - 0.054 * i);
      positions.setXYZ(
        i,
        u * (0.19 + 0.086 * Math.cos(i * 2.4)) + 0.133 * Math.sin(u * 2.1 + i),
        0.13 + u * (0.44 + 0.034 * i) + 0.057 * Math.cos(4 * u + i),
        0.12 + u * (0.09 + 0.112 * Math.sin(i * 2.4)) + 0.13 * Math.cos(u * 1.21 + i),
      );
    }
    positions.needsUpdate = true;
  };
}

function butterfly(world, head) {
  const body = group(world);
  body.scale.setScalar(1.214);
  const map = bitmap(64, 64, (c) => {
    const wing = new Path2D("M0 28 Q31 -7 61 6 Q66 25 42 37 Q57 58 25 62 Q12 62 0 37Z");
    c.fillStyle = "#443724";
    c.fill(wing);
    c.scale(0.864, 0.821);
    c.translate(0, 6);
    c.fillStyle = "#fff5bc";
    c.fill(wing);
    c.strokeStyle = "#cb8135";
    c.lineWidth = 3;
    c.stroke(new Path2D("M0 29 L41 12 M0 30 L48 25 M0 30 L39 46 M0 30 L24 55"));
    c.fillStyle = "#4c3b22";
    c.beginPath();
    c.arc(42, 20, 6, 0, PI * 2);
    c.fill();
  });
  const wings = [];
  const paper = new T.MeshBasicMaterial({ map, alphaTest: 0.41, side: T.DoubleSide });
  for (const side of [-1, 1]) {
    const hinge = group(body);
    const wing = mesh(hinge, new T.PlaneGeometry(0.158, 0.217), paper, side * 0.079, 0, 0);
    wing.rotation.x = -PI / 2;
    wing.scale.x = side;
    wings.push({ hinge, side });
  }
  mesh(body, new T.SphereGeometry(1, 8, 5), 0x271b0c).scale.set(0.015, 0.014, 0.093);
  const point = new T.Vector3();
  const path = new T.CatmullRomCurve3(
    [
      [1.7, 1.332, -2.655],
      [1.986, 1.512, -2.261],
      [1.427, 2.221, -2.422],
      [0.878, 2.485, -1.501],
      [1.7, 2.742, -0.7],
      [1.7, 2.738, -0.44],
      [1.176, 3.244, 0.848],
      [0.036, 3.234, 2.006],
      [0.736, 2.459, 2.937],
      [1.086, 1.29, 3.18],
      [1.64, 0.697, 2.61],
      [2.82, 1.064, 1.453],
      [2.825, 1.49, -1.941],
    ].map((p) => new T.Vector3(...p)),
    true,
  );
  const hitArea = new T.Sphere(body.position, 0.211);
  let land = 0,
    start = -10,
    from = 0,
    to = 0;
  function call(t, reduced) {
    start = reduced ? t - 1.36 : t;
    from = land;
    to = land > 0.5 ? 0 : 1;
  }
  function animate(t, day) {
    body.visible = day;
    if (!day) return;
    const u = t % 21;
    const natural = T.MathUtils.smoothstep(u, 3.15, 5) * (1 - T.MathUtils.smoothstep(u, 7.69, 8.89));
    const age = t - start;
    const arc = T.MathUtils.smoothstep(age, 0, 1.36);
    land = T.MathUtils.lerp(T.MathUtils.lerp(from, to, arc), natural, T.MathUtils.smoothstep(age, 3.6, 5.4));
    const flyTime = u - Math.max(0, Math.min(4, u - 4));
    path.getPoint(flyTime / 17, body.position);
    body.position.y += 0.059 * Math.sin(t * 9.043) + 0.056 * Math.cos(t * 4.734);
    body.position.lerp(head.localToWorld(point.set(0.227, 0.494, 0.065)), land);
    body.position.y += 0.87 * Math.sin(arc * PI);
    body.rotation.set(
      0.15 * Math.cos(t * 6) * (1 - land),
      0.586 + 0.595 * Math.cos(t * 1.121) * (1 - land),
      0.47 * Math.sin(t * 4.021) * (1 - land),
    );
    const flap = T.MathUtils.lerp(0.631 + 0.755 * Math.sin(t * 31.1), 1.027 + 0.319 * Math.sin(t * 3.47), land);
    for (const { hinge, side } of wings) hinge.rotation.z = flap * side;
  }
  return { animate, call, hit: (ray) => body.visible && ray.intersectsSphere(hitArea) };
}

export function breeze(world, head, brush) {
  const wires = looseWires(world);
  const falling = fallingLeaves(world);
  const flight = butterfly(world, head);
  const seeds = seedFluff(world, brush);
  return {
    overButterfly: flight.hit,
    callButterfly: flight.call,
    animate(t, day) {
      wires(t);
      falling(t);
      flight.animate(t, day);
      seeds(t);
    },
  };
}
