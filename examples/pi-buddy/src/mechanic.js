import { homeYaw } from "./idle.js";
import { home } from "./companion.js";
import { scarf } from "./scarf.js";
import * as T from "three";
import { PI, bitmap, block, halo, cable, drum, flat, footprint, group, light, mesh, random } from "./shapes.js";
import { consoleFrame } from "./terminal.js";
import { patinateRobot } from "./weathering.js";

// Several scales of noise break the edges of the old enamel into islands.
// The rim wears through to iron first, leaving ochre primer and verdigris.
function plate(enamel, seed, daylight) {
  const rng = random(seed);
  const map = bitmap(512, 256, (c, w, h) => {
    const pigment = c.createImageData(w, h);
    const randoms = Float32Array.from({ length: 256 * 256 }, rng);
    const get = (x, y) => randoms[(x & 255) + (y & 255) * 256];
    function noise(x, y) {
      const i = Math.floor(x),
        j = Math.floor(y);
      const u = x - i,
        v = y - j;
      return (
        (1 - v) * ((1 - u) * get(i, j) + u * get(i + 1, j)) + v * ((1 - u) * get(i, j + 1) + u * get(i + 1, j + 1))
      );
    }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const blot = noise(x / 16, y / 21);
        const stain = noise(x / 7, y / 5);
        const grain = rng();
        const edge = Math.max(0, 1 - Math.min(y, h - y) / 19);
        const wear = 0.32 * blot + 0.24 * stain + 0.27 * noise(x / 2, y / 3) + 0.17 * grain + 0.193 * edge;
        const rust = blot > 0.88 ? [68, 94, 79] : stain > 0.56 ? [109, 63, 33] : [58, 50, 36];
        const paint = wear > 0.661 ? rust : wear > 0.633 ? [146, 91, 50] : wear > 0.615 ? [220, 190, 131] : enamel;
        const shade = 0.522 + noise(x / 59, y / 42) * 0.523 + grain * 0.23 - 0.216 * edge;
        const offset = (x + w * y) * 4;
        for (let k = 0; k < 3; k++) pigment.data[offset + k] = paint[k] * shade;
        pigment.data[offset + 3] = 255;
      }
    c.putImageData(pigment, 0, 0);
    for (let i = 0; i < 220; i++) {
      const x = rng() * w,
        y = rng() * h;
      c.strokeStyle = i % 2 ? "#fce2ad83" : "#271c118a";
      c.lineWidth = 0.77;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + rng() * 15, y + (rng() - 0.62) * 23);
      c.stroke();
    }
  });
  map.minFilter = T.LinearMipmapLinearFilter;
  map.magFilter = T.LinearFilter;
  map.generateMipmaps = true;
  const metal = new T.MeshPhongMaterial({ map, specular: 0x46331a, shininess: 18, emissive: 0x100c06 });
  // The camera is orthographic, so the view direction is +Z in view space.
  metal.onBeforeCompile = (shader) => {
    shader.uniforms.daylight = daylight;
    shader.fragmentShader =
      "uniform float daylight;\n" +
      shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `
      float grazing = pow(1. - clamp(normal.z, 0., 1.), 2.6);
      float rim = smoothstep(-0.4, 0.85, dot(normal.xy, vec2(0.72,0.69)));
      outgoingLight += grazing * rim * mix(vec3(0.17,0.22,0.35),vec3(0.52,0.31,0.105),daylight);
      #include <opaque_fragment>
    `,
      );
  };
  return metal;
}
const iron = 0x33271b,
  rim = 0x865637,
  edge = 0xbb945d,
  ink = 0x151714;
function ball(p, paint, r, x = 0, y = 0, z = 0) {
  return mesh(p, new T.SphereGeometry(r, 16, 10), paint, x, y, z);
}
function turned(p, paint, outline) {
  return mesh(
    p,
    new T.LatheGeometry(
      outline.map(([r, y]) => new T.Vector2(r, y)),
      40,
      -PI,
    ),
    paint,
  );
}
function bead(p, paint, r, t, y) {
  const ring = mesh(p, new T.TorusGeometry(r, t, 7, 36), paint, 0, y, 0);
  ring.rotation.x = PI / 2;
  return ring;
}

function eyepiece(head, s, metals) {
  const { bronze, paint } = metals;
  const pivot = group(head, s * 0.263, 0.059, 0.358);
  pivot.rotation.y = s * 0.305;
  pivot.scale.setScalar(s === 1 ? 1.02 : 0.866);
  const housing = group(pivot);
  housing.rotation.x = PI / 2;
  turned(housing, ink, [
    [0.151, -0.128],
    [0.187, -0.06],
    [0.181, 0.058],
    [0.146, 0.174],
    [0, 0.175],
  ]);
  turned(housing, s > 0 ? bronze : paint, [
    [0.174, -0.053],
    [0.183, 0.066],
    [0.153, 0.096],
    [0.149, 0.184],
    [0.12, 0.193],
  ]);
  bead(housing, iron, 0.171, 0.013, 0.075);
  bead(housing, rim, 0.149, 0.013, 0.116);
  bead(housing, ink, 0.154, 0.014, 0.151);
  bead(housing, s > 0 ? edge : 0xcaaf7a, 0.133, 0.018, 0.18);
  bead(housing, iron, 0.107, 0.014, 0.18);
  drum(housing, rim, 0.111, 0.016, 0, 0.172, 0);
  for (let j = 0; j < 6; j++) {
    const angle = (2 * PI * j) / 6;
    ball(housing, iron, 0.011, 0.134 * Math.cos(angle), 0.191, 0.134 * Math.sin(angle));
  }
  const glass = group(pivot, 0, 0, 0.189);
  if (s === 1) {
    const crack = flat(0x807b63);
    cable(glass, crack, 0.0036, [
      [0.091, 0.049, 0.013],
      [0.052, 0.031, 0.032],
      [0.057, 0.011, 0.033],
      [0.021, -0.013, 0.036],
    ]);
    cable(glass, crack, 0.003, [
      [0.056, 0.01, 0.033],
      [0.089, -0.013, 0.021],
    ]);
  }
  const lens = ball(glass, new T.MeshPhongMaterial({ color: 0x121d1b, specular: 0x40382b, shininess: 33 }), 0.106);
  lens.scale.z = 0.332;
  const glint = group(glass, 0, 0, 0.032);
  const light = ball(glint, flat(0xb7b08c), 0.021, -0.026, 0.029, 0);
  light.scale.set(1.18, 0.54, 0.52);
  return (open, x, y) => {
    glass.scale.y = open;
    glint.position.x = x * 0.022;
    glint.position.y = y * 0.022;
  };
}

function helmet(body, metals) {
  const { paint, bronze, green } = metals;
  const head = group(body);
  // A pressed steel crown, a rain brim and an inset lower jaw.
  turned(head, iron, [
    [0, -0.249],
    [0.318, -0.241],
    [0.487, -0.181],
    [0.497, -0.118],
    [0.459, -0.065],
    [0.49, 0],
  ]);
  turned(head, green, [
    [0.106, -0.247],
    [0.383, -0.233],
    [0.477, -0.208],
    [0.511, -0.171],
    [0.501, -0.117],
    [0.483, -0.1],
  ]);
  bead(head, rim, 0.499, 0.014, -0.119);
  bead(head, ink, 0.49, 0.014, -0.095);
  const dome = [
    [0.494, -0.054],
    [0.507, -0.034],
    [0.512, 0.104],
    [0.506, 0.237],
    [0.479, 0.291],
  ];
  for (let i = 1; i <= 12; i++) {
    const a = (i * PI) / 24;
    dome.push([0.479 * Math.cos(a), 0.291 + 0.207 * Math.sin(a)]);
  }
  turned(head, paint, dome);
  bead(head, iron, 0.498, 0.017, -0.056);
  turned(head, green, [
    [0.467, 0.219],
    [0.506, 0.229],
    [0.508, 0.295],
    [0.468, 0.342],
    [0.435, 0.351],
  ]);
  bead(head, iron, 0.502, 0.01, 0.291);
  // The brim projects further over the optical tubes than at the back.
  const brim = group(head, 0, 0, 0.058);
  brim.scale.z = 1.114;
  turned(brim, green, [
    [0.41, 0.271],
    [0.55, 0.221],
    [0.565, 0.237],
    [0.532, 0.262],
    [0.453, 0.296],
  ]);
  bead(brim, iron, 0.553, 0.015, 0.232);
  for (const angle of [0, PI / 2, PI, -PI / 2]) {
    const strip = group(head);
    strip.rotation.y = angle;
    cable(
      strip,
      0x543921,
      0.009,
      dome.map(([r, y]) => [0, y, r + 0.001]),
    );
    for (const i of [1, 2, 7, 11]) {
      const [r, y] = dome[i];
      ball(strip, iron, 0.017, 0.032, y, r - 0.003);
      ball(strip, edge, 0.009, 0.032, y + 0.005, r + 0.006);
    }
  }
  for (const s of [-1, 1]) {
    const ear = group(head, 0.494 * s, 0.061, -0.063);
    ear.rotation.z = (-s * PI) / 2;
    drum(ear, iron, 0.14, 0.089, 0, 0, 0, 16);
    drum(ear, bronze, 0.115, 0.065, 0, 0.056, 0, 18);
    drum(ear, iron, 0.055, 0.023, 0, 0.098, 0, 6);
    cable(head, rim, 0.02, [
      [s * 0.534, 0.061, -0.157],
      [s * 0.544, -0.172, -0.216],
      [s * 0.299, -0.276, -0.183],
    ]);
  }
  for (let j = -3; j <= 3; j++) {
    const strip = group(head);
    strip.rotation.y = PI + 0.101 * j;
    block(strip, ink, 0.018, 0.135, 0.022, 0, 0.073, 0.51);
  }
  const eyes = [-1, 1].map((s) => eyepiece(head, s, metals));
  const stem = group(head, -0.174, 0.468, -0.086);
  stem.rotation.z = 0.161;
  drum(stem, iron, 0.086, 0.055, 0, 0.026, 0, 8);
  for (const h of [0.067, 0.105, 0.143]) bead(stem, rim, 0.043, 0.014, h);
  drum(stem, iron, 0.031, 0.262, 0, 0.164, 0);
  drum(stem, bronze, 0.059, 0.077, 0, 0.298, 0);
  bead(stem, iron, 0.055, 0.01, 0.331);
  ball(stem, flat(0xf7983e), 0.041, 0, 0.337, 0);
  halo(stem, 0xff6214, 0.28, 0.534, 0, 0.347, 0.023);
  return { head, eyes };
}

function chassis(body, { paint, green, bronze }) {
  const sections = [];
  for (let i = 0; i < 3; i++) {
    const part = group(body);
    const r = 0.239 + i * 0.021;
    turned(part, [green, bronze, paint][i], [
      [0, -0.108],
      [r - 0.028, -0.106],
      [r, -0.077],
      [r + 0.005, 0.042],
      [r - 0.003, 0.109],
      [r - 0.032, 0.126],
      [0, 0.13],
    ]);
    bead(part, iron, r - 0.004, 0.018, -0.072);
    bead(part, edge, r + 0.002, 0.008, -0.048);
    for (let j = 0; j < 9; j++) {
      const a = (j * PI * 2) / 9;
      ball(part, iron, 0.015, r * Math.sin(a), 0.006, r * Math.cos(a));
    }
    sections.push(part);
  }
  const collar = sections[2];
  turned(collar, green, [
    [0.24, 0.026],
    [0.307, 0.067],
    [0.32, 0.138],
    [0.295, 0.179],
    [0.174, 0.215],
    [0, 0.218],
  ]);
  bead(collar, iron, 0.314, 0.012, 0.124);
  drum(collar, iron, 0.132, 0.211, 0, 0.226, 0);
  bead(collar, edge, 0.144, 0.018, 0.253);
  // The leather tool roll is bolted to the upper ring, so the cylinders
  // can still retract below it.
  const pack = group(collar, 0, 0, -0.306);
  block(pack, 0x5b321c, 0.452, 0.274, 0.141, 0, -0.063, 0);
  block(pack, 0x713f24, 0.484, 0.122, 0.175, 0, 0.046, -0.012);
  drum(pack, 0x745338, 0.081, 0.549, 0, 0.157, -0.028, 14).rotation.z = PI / 2;
  for (const s of [-1, 1]) {
    const x = s * 0.156;
    block(pack, iron, 0.042, 0.285, 0.177, x, -0.029, -0.019);
    drum(pack, iron, 0.087, 0.046, x, 0.157, -0.028, 14).rotation.z = PI / 2;
    block(pack, edge, 0.057, 0.053, 0.016, x, -0.014, -0.11);
  }
  return sections;
}

// Each rod runs between joints in body space. The pistons extend with
// the torso and the wrists can stay planted over the sloped keys.
function piston(body, paint, r, exposed = false) {
  const rod = group(body);
  const axis = new T.Vector3(0, 1, 0),
    v = new T.Vector3();
  drum(rod, paint, exposed ? r * 0.68 : r, 1, 0, 0.5, 0);
  if (exposed) {
    const coil = [];
    for (let i = 0; i <= 64; i++) {
      const a = (i * PI) / 4;
      coil.push([r * 1.43 * Math.sin(a), 0.33 + 0.009 * i, r * 1.43 * Math.cos(a)]);
    }
    cable(rod, 0xbd9166, 0.012, coil);
    cable(rod, 0x251712, 0.014, [
      [0, 0.16, 0],
      [0.085, 0.38, -0.031],
      [0.091, 0.76, -0.024],
      [0, 0.97, 0],
    ]);
  }
  drum(rod, iron, r * 1.31, 0.27, 0, 0.16, 0);
  drum(rod, edge, r * 1.33, 0.052, 0, 0.299, 0);
  return (a, b) => {
    v.subVectors(b, a);
    rod.position.copy(a);
    rod.scale.y = v.length();
    rod.quaternion.setFromUnitVectors(axis, v.normalize());
  };
}

// The base of the chassis is 0.56 above the platform. Plant the hands,
// lower the chassis, then slide the heels forward, one after the other.
function sittingPose() {
  const seat = {};
  const { smoothstep } = T.MathUtils;
  return (progress) => {
    seat.turn = smoothstep(progress, 0, 0.32);
    seat.brace = smoothstep(progress, 0.15, 0.61);
    seat.lower = smoothstep(progress, 0.17, 0.69);
    seat.drop = 0.56 * seat.lower;
    seat.back = 0.203 * seat.lower;
    seat.settle = smoothstep(progress, 0.59, 1);
    seat.fold = smoothstep(progress, 0.08, 0.44) * (1 - seat.settle);
    return seat;
  };
}

function limb(body, brass, s, brush, head) {
  const steel = new T.MeshPhongMaterial({ color: 0x695338, specular: 0xf1cd88, shininess: 21 });
  const upper = piston(body, steel, 0.034),
    lower = piston(body, steel, 0.032, s === 1);
  const thigh = piston(body, steel, 0.044),
    shin = piston(body, steel, 0.038);
  const shoulder = ball(body, brass, 0.084);
  const elbow = ball(body, iron, 0.054);
  const knee = ball(body, iron, 0.064);
  const hand = group(body);
  ball(hand, iron, 0.067);
  turned(hand, brass, [
    [0.068, -0.111],
    [0.097, -0.093],
    [0.091, -0.017],
    [0.054, 0.043],
  ]);
  for (const side of [-1, 1]) {
    cable(hand, side > 0 ? edge : rim, 0.024, [
      [0, -0.068, side * 0.055],
      [0, -0.124, side * 0.079],
      [0, -0.183, side * 0.046],
    ]);
  }
  bead(hand, iron, 0.083, 0.014, -0.089);
  const boot = group(body);
  const shadow = footprint(body, 0.54, 0.68);
  boot.rotation.order = "YXZ";
  ball(boot, ink, 1, 0, -0.055, 0.046).scale.set(0.129, 0.043, 0.189);
  ball(boot, brass, 1, 0, -0.023, 0.038).scale.set(0.117, 0.075, 0.177);
  drum(boot, iron, 0.075, 0.064, 0, 0.027, 0);
  bead(boot, edge, 0.072, 0.011, 0.059);
  const hip = new T.Vector3(0.151 * s, 0.592, 0);
  const up = new T.Vector3();
  const grip = new T.Vector3();
  const reachPoint = new T.Vector3();
  function poseArm(weight, ex, ey, ez, hx, hy, hz, rz, rx) {
    elbow.position.lerp(up.set(s * ex, ey, ez), weight);
    hand.position.lerp(up.set(s * hx, hy, hz), weight);
    hand.rotation.z = T.MathUtils.lerp(hand.rotation.z, s * rz, weight);
    hand.rotation.x = T.MathUtils.lerp(hand.rotation.x, rx, weight);
  }
  // Keep the claw at the brim or lens as the helmet nods and tilts.
  function touchHelmet(weight, ex, ey, hx, hy, hz, angle) {
    grip
      .set(s * hx, hy, hz)
      .applyQuaternion(head.quaternion)
      .add(head.position);
    poseArm(weight, ex, ey, 0.4, grip.x * s, grip.y, grip.z, angle + s * head.rotation.z, head.rotation.x);
  }
  function move(t, step, lift, baseLift, reach, raise, beat, state, seat) {
    const { sitting, salute, dip, idle, waiting, failed, keys, play } = state;
    const { bend, sweep, watch } = idle;
    const sway = (step + idle.gait) * s;
    const stride = 0.14 * step * s + (s < 0 ? idle.left : idle.right);
    const upStep = Math.max(0, s * idle.lift);
    // Keep both soles grounded through the squat. The far leg stretches
    // out, heel down and toe up, while the near knee stays bent.
    const extend = T.MathUtils.smoothstep(sitting, 0.52 + 0.05 * s, 0.93 + 0.05 * s);
    const toe = extend * (s < 0 ? 1.24 : 0.57);
    hip.set(0.151 * s, 0.592 + baseLift + 0.09 * seat.lower, 0.096 * seat.lower);
    boot.position.set(
      s * (0.267 + 0.095 * extend),
      0.102 + 0.101 * Math.max(0, step * s) + 0.113 * upStep - idleBob(idle) + seat.drop + 0.045 * toe,
      T.MathUtils.lerp(stride + 0.052 * s + seat.back, s < 0 ? 0.682 : 0.525, extend),
    );
    boot.rotation.y = s * (0.316 + 0.133 * extend);
    boot.rotation.x = upStep * 0.21 - toe;
    boot.position.x += s * 0.118 * play.air;
    boot.position.y += 0.074 * play.air;
    boot.rotation.x += 0.35 * play.air;
    if (play.bench) {
      const kick = s * Math.sin(t * 3.82);
      boot.position.lerp(up.set(0.224 * s, 0.186 + 0.07 * kick, 0.605 + 0.185 * kick), play.bench);
      boot.rotation.x -= (0.38 + 0.41 * kick) * play.bench;
    }
    shadow.position.set(boot.position.x, 0.012 - body.position.y, boot.position.z + 0.033);
    shadow.material.opacity = 1 - 0.65 * Math.max(upStep, step * s, play.air);
    knee.position.lerpVectors(hip, boot.position, 0.47);
    const tuck = seat.lower * (1 - extend);
    knee.position.z +=
      0.086 + Math.abs(stride) * 0.51 + bend * 0.146 + 0.144 * seat.fold * (1 - extend) - 0.075 * extend;
    knee.position.x += s * (0.05 + 0.079 * tuck);
    knee.position.y += 0.212 * tuck + (s < 0 ? 0.054 : 0.211) * extend;
    // Fold the knees forward and out as the rings telescope into each other.
    const squat = Math.max(0, -baseLift);
    knee.position.z += 0.56 * squat;
    knee.position.x += s * 0.37 * squat;
    knee.position.lerp(up.set(s * 0.235, 0.609, 0.426), play.bench);
    thigh(hip, knee.position);
    shin(knee.position, boot.position);

    shoulder.position.set(0.289 * s, 1.083 + lift, 0.22 * bend + 0.128 * seat.fold - 0.138 * seat.settle + 0.28 * dip);
    const flick = 0.032 * Math.sin(t * 2.76);
    elbow.position.set((0.57 + flick) * s, 0.965 + lift * 0.72, -0.015 - 0.112 * sway);
    hand.position.set((0.739 + flick * 1.31) * s, 0.682 + lift * 0.44, 0.122 - 0.273 * sway);
    hand.rotation.z = s * (0.23 + flick);
    hand.rotation.x = -0.112;
    if (bend > 0) {
      // One arm steadies the torso on the bent knee while the other
      // skims the seed heads in a shallow arc.
      if (s > 0) {
        elbow.position.lerp(up.set(0.542 + 0.084 * sweep, 0.773, 0.566), bend);
        hand.position.lerp(up.set(0.108 + 0.313 * sweep, 0.623 + 0.045 * sweep ** 2, 0.95 - 0.06 * sweep ** 2), bend);
        hand.rotation.x -= 0.46 * bend;
        hand.rotation.z += bend * (-0.65 + 0.25 * sweep);
      } else {
        elbow.position.lerp(up.set(-0.536, 0.778, -0.02), bend);
        hand.position.lerp(up.set(-0.311, 0.649, 0.226), bend);
      }
    }
    if (watch && s > 0) {
      elbow.position.lerp(up.set(0.788, 1.348, 0.249), watch);
      hand.position.lerp(up.set(0.458, 0.155, 0.496).applyQuaternion(head.quaternion).add(head.position), watch);
      hand.rotation.z -= 2.26 * watch;
    }
    if (waiting && s > 0) {
      elbow.position.lerp(up.set(0.535, 0.895, 0.232), waiting);
      hand.position.lerp(up.set(0.774, 1.19 + 0.052 * beat, 0.452), waiting);
      hand.rotation.z += waiting * (2.19 + 0.21 * beat);
    }
    if (failed) {
      elbow.position.lerp(up.set(0.433 * s, 0.726, 0.058), failed);
      hand.position.lerp(up.set(0.481 * s, 0.442, 0.109), failed);
    }
    if (seat.brace) {
      elbow.position.lerp(up.set(0.533 * s, 0.908, -0.34), seat.brace);
      hand.position.lerp(up.set(0.579 * s, 0.756, -0.227), seat.brace);
      hand.rotation.x += 0.397 * seat.brace;
      hand.rotation.z += s * 0.172 * seat.brace;
    }
    if (salute) {
      // The right hand crosses the breastplate before the chassis tips.
      if (s > 0) {
        elbow.position.lerp(up.set(0.535, 0.801 + 0.64 * lift, 0.239 + 0.18 * dip), salute);
        hand.position.lerp(up.set(0.114, 0.97 + lift, 0.409 + 0.195 * dip), salute);
        hand.rotation.z = T.MathUtils.lerp(hand.rotation.z, -1.71, salute);
      } else {
        elbow.position.lerp(up.set(-0.477, 0.798, -0.055), salute);
        hand.position.lerp(up.set(-0.391, 0.488, -0.016), salute);
      }
    }
    if (play.bench) poseArm(play.bench, 0.505, 0.902, -0.065, 0.482, 0.735, 0.117, 0, -0.24);
    if (raise > 0) {
      hand.rotation.z += s * raise * 2.53;
      elbow.position.lerp(up.set(0.706 * s, 1.28 + lift, 0.048), raise);
      hand.position.lerp(up.set((0.86 + 0.138 * Math.sin(t * 14)) * s, 1.699 + lift, 0.156), raise);
    }
    if (play.palm && play.side === s) {
      const push = play.slap;
      poseArm(
        play.palm,
        0.675,
        1.239,
        0.196 + 0.24 * push,
        0.817 + 0.045 * beat,
        1.665 + 0.065 * beat + 0.121 * push,
        0.415 + 0.543 * push,
        2.84,
        0.49,
      );
    }
    if (play.tidy && s > 0) {
      const tug = 0.082 * Math.cos(play.age * 11);
      poseArm(play.tidy, 0.635, 0.868, 0.252, 0.468 + tug, 1.119 + tug, 0.018, 3.87, -0.21);
    }
    if (play.tip) {
      if (s > 0) touchHelmet(play.tip, 0.886, 1.31 + lift, 0.559, 0.142, 0.469, 4.12);
      else poseArm(play.tip, 0.697, 0.888, -0.038, 0.405, 0.83, 0.193, -0.94, -0.22);
    }
    if (play.peek) {
      const reveal = s > 0 ? play.uncover : 0;
      touchHelmet(play.peek, 0.584, 1.026, 0.325 + 0.29 * reveal, -0.021 - 0.31 * reveal, 0.68, 3.57 - 0.97 * reveal);
    }
    if (play.cheer) {
      poseArm(play.cheer, 0.651, 1.237 + lift, 0.073, 0.884, 1.615 + lift, 0.125, 2.59, 0.14);
    }
    if (s > 0 && play.carry) {
      const give = play.offer;
      poseArm(
        play.carry * (1 - bend),
        0.562,
        0.867 + 0.133 * give,
        0.303,
        0.454 + 0.122 * give,
        1.047 + 0.172 * give + 0.033 * beat,
        0.515 + 0.436 * give,
        0.128,
        -1.606,
      );
    }
    // Match the point between the pincers to the stem before changing
    // ownership. The flower stays upright as the wrist rotates.
    if (s > 0 && (play.place || (bend && (play.kind === "pick" || play.kind === "replace")))) {
      const placing = play.place > 0;
      const weight = placing ? play.place : bend;
      reachPoint.copy(placing ? state.cup : state.stem);
      if (placing) {
        reachPoint.y += 0.298 * (1 - T.MathUtils.smoothstep(play.age, 0.685, 1.051));
        elbow.position.lerp(up.set(0.466, 1.298, 0.643), weight);
      }
      body.worldToLocal(reachPoint);
      grip.set(0, -0.142, 0).applyQuaternion(hand.quaternion);
      hand.position.lerp(reachPoint.sub(grip), weight);
    }
    if (reach > 0) {
      const press = Math.sin(keys) * s;
      elbow.position.lerp(up.set(0.461 * s, 1.126 + lift, 0.525), reach);
      hand.position.lerp(
        up.set((0.282 + 0.088 * Math.sin(t * 5 + s)) * s, 1.531 + 0.05 * press - 0.011 * beat, 0.996 + 0.035 * beat),
        reach,
      );
      hand.rotation.x -= 0.32 * reach;
    }
    upper(shoulder.position, elbow.position);
    lower(elbow.position, hand.position);
    if (s > 0) {
      if (bend > 0) hand.localToWorld(brush.set(0, -0.175, 0));
      else brush.y = 2;
    }
  }
  return { move, hand };
}

function idleBob(idle) {
  return 0.032 * Math.abs(idle.lift) - 0.166 * idle.bend;
}

export function makeMechanic(world, field) {
  const body = group(world);
  const metals = {
    paint: plate([215, 190, 137], 928, field.daylight),
    green: plate([90, 108, 87], 241, field.daylight),
    bronze: plate([165, 115, 65], 129, field.daylight),
  };
  const { head, eyes } = helmet(body, metals);
  const parts = chassis(body, metals);
  const waist = piston(body, metals.bronze, 0.153);
  const spring = piston(body, iron, 0.143, true);
  const sit = sittingPose();
  patinateRobot(head, parts[0], field);
  const animateScarf = scarf(parts[2], field);
  const brush = field.brush.value;
  const limbs = [-1, 1].map((s) => limb(body, metals.bronze, s, brush, head));
  const key = light(world, 0xffdfa9, 2.28, 3.67);
  const up = new T.Vector3(0, 1, 0);
  const { x, z, yaw } = consoleFrame;
  const walkTo = new T.Vector3(x + 1.784 * Math.sin(yaw), 0.018, z + 1.784 * Math.cos(yaw));
  const start = new T.Vector3(home.x, 0.018, home.z);
  return {
    head,
    body,
    hands: limbs.map((limb) => limb.hand),
    animate(t, state) {
      const { typing, salute, dip, sitting, waiting, failed, pet, lookX, lookY, idle, play } = state;
      const seat = sit(sitting);
      const { bend, watch, sweep, walk } = idle;
      const wave = Math.max(play.wave, Math.sin(pet * PI)) * (1 - typing) * (1 - seat.brace) * (1 - salute);
      const steps = Math.max(2, Math.round(Math.abs(walkTo.z - start.z - idle.offset) / 0.284));
      const step = Math.sin(typing * steps * PI);
      const reach = T.MathUtils.smoothstep(typing, 0.78, 1);
      const beat = Math.sin(t * 2.76);
      body.position.lerpVectors(start, walkTo, typing);
      body.position.x += (idle.x || 0) * (1 - typing) - 0.731 * play.bench;
      body.position.z += idle.offset * (1 - typing);
      body.position.y += 0.035 * Math.abs(step) + idleBob(idle) - seat.drop + 0.39 * play.air;
      const facing = T.MathUtils.lerp(idle.yaw, homeYaw, Math.max(salute, waiting, failed, wave)) + 0.278 * salute;
      // Turn the short way if the agent starts while we're walking back.
      const deskYaw = idle.yaw > yaw ? yaw + PI : yaw - PI;
      const approachDistance = Math.max(0, 1 - idle.offset / (walkTo.z - start.z));
      const approach = T.MathUtils.smoothstep(typing, 0.43 * approachDistance, 0.93);
      const turn = 0.602 * T.MathUtils.smoothstep(typing, 0, 0.3) * approachDistance;
      const heading = T.MathUtils.lerp(facing - turn, deskYaw, approach);
      // Keep the pool of light in place as the robot sits, so it doesn't
      // sweep across the curved glass of the terminal.
      key.position
        .set(-1.24, 2.71 + seat.drop, 1.31)
        .applyAxisAngle(up, heading)
        .add(body.position);
      body.rotation.y = T.MathUtils.lerp(heading, -0.12, seat.turn);
      const greeting = Math.max(play.wave, play.palm, play.tidy, play.tip, play.peek, play.cheer);
      const faceViewer = Math.max(greeting, play.stretching, play.rub, play.offer, play.inviting);
      const delta = state.viewer - body.rotation.y;
      body.rotation.y += faceViewer * Math.atan2(Math.sin(delta), Math.cos(delta));
      body.translateZ(-seat.back);
      const rock = play.rub * (0.194 * Math.sin(4 * t) + 0.158 * play.stroke);
      const tug = play.tidy * (0.55 + 0.34 * Math.cos(play.age * 11 - 0.61));
      const baseLift = play.stretch * (play.stretch < 0 ? 0.57 : 0.13) - 0.146 * play.crouch;
      const lift =
        play.stretch -
        0.208 * play.crouch +
        0.092 * play.air -
        0.103 * play.nod -
        0.072 * play.peek +
        0.021 * beat +
        0.152 * reach +
        0.057 * wave -
        0.177 * bend -
        0.179 * failed -
        0.108 * seat.fold -
        0.031 * seat.lower -
        0.124 * dip -
        0.113 * play.rub +
        0.083 * play.slap +
        0.061 * play.joy;
      const moving = Math.max(walk, Math.sin(typing * PI));
      const glance =
        T.MathUtils.smoothstep(Math.cos(0.41 * t - 3.575), 0.825, 1) *
        (1 - seat.turn) *
        (1 - typing) *
        (1 - salute) *
        (1 - Math.max(bend, walk, watch, waiting, failed, faceViewer, play.carry, play.glance));
      // Let the heavy upper plates lag behind the alternating footsteps.
      const lean =
        0.061 +
        0.119 * moving +
        0.036 * reach +
        0.243 * bend +
        0.194 * seat.fold -
        0.254 * seat.settle +
        0.406 * dip +
        0.156 * play.place -
        0.134 * play.bench;
      parts.forEach((part, i) => {
        part.position.y = 0.664 + baseLift + i * (0.192 + (lift - baseLift) / 2);
        part.position.z = lean * i * 0.36;
        part.rotation.x = lean * i * 0.296;
        part.rotation.z = -(step + idle.gait) * i * 0.034;
      });
      waist(parts[0].position, parts[1].position);
      spring(parts[1].position, parts[2].position);
      animateScarf(t, moving, typing, tug + 0.31 * play.air);
      head.position.set(-0.051 * (step + idle.gait) - 0.041 * bend, 1.558 + lift, lean);

      head.rotation.order = "YXZ";
      head.rotation.y =
        (0.038 +
          0.218 * lookX +
          glance * 1.134 -
          0.213 * moving +
          0.128 * Math.sin(t * 1.175) +
          bend * (0.087 + sweep * 0.217) +
          0.39 * idle.look +
          0.41 * idle.turn +
          watch * (0.21 + 0.45 * Math.sin(t * 2.25))) *
        (1 - typing);
      head.rotation.x =
        -0.201 -
        0.211 * glance +
        0.059 * Math.cos(t * 2.41) +
        0.11 * typing -
        0.137 * lookY +
        0.658 * bend -
        0.343 * idle.look +
        0.38 * seat.fold -
        0.129 * wave;
      head.rotation.y += seat.settle * (0.396 + 0.338 * Math.sin(t * 0.53));
      head.rotation.x -= seat.settle * (0.207 + 0.112 * Math.sin(t * 0.77));
      head.rotation.y += 0.45 * waiting + 0.23 * failed * Math.sin(t * 6.25);
      head.rotation.x += 0.407 * failed - 0.121 * waiting;
      head.rotation.y = T.MathUtils.lerp(head.rotation.y, 0.218, salute);
      head.rotation.x = T.MathUtils.lerp(head.rotation.x, -0.294 + 0.938 * dip, salute);
      head.rotation.z =
        0.034 * Math.sin(t * 1.89) + play.waveSide * wave * 0.182 + 0.074 * seat.settle - 0.164 * waiting;
      head.position.x += 0.089 * rock;
      head.rotation.y += 0.52 * play.tidy + 0.71 * Math.sin(play.age * 2.34) * play.look - 0.44 * play.bench;
      head.rotation.x +=
        0.25 * play.rub +
        0.26 * play.stretch +
        0.21 * play.tidy -
        0.58 * play.glance -
        0.115 * play.palm +
        0.194 * play.joy * Math.sin(play.age * 9.7) +
        0.165 * play.bench * Math.sin(t * 2);
      head.rotation.z += rock - 0.209 * tug + 0.18 * play.offer;
      head.rotation.z += play.inviting * (0.254 + 0.076 * Math.sin(t * 3));
      head.rotation.x += 0.442 * play.nod - 0.225 * play.cheer + 0.22 * play.crouch;
      head.rotation.z += 0.128 * play.tip - 0.32 * play.uncover;
      head.rotation.y *= 1 - Math.max(play.peek, play.tip);
      const blink = Math.max(
        T.MathUtils.smoothstep(Math.cos(1.71 * t - 3.61), 0.977, 1),
        0.89 * play.nod,
        0.88 * play.peek * (1 - play.uncover),
        0.81 * play.cheer,
        0.93 * play.rub,
        Math.max(0, -play.stretch) * 1.85,
        0.67 * play.joy,
      );
      eyes.forEach((eye, i) =>
        eye(1 - 0.94 * Math.max(blink, i * 2 - 1 === play.waveSide ? wave ** 5 : 0), lookX, lookY),
      );
      key.intensity = (3.18 - 2.31 * reach) * (0.54 + 0.46 * field.daylight.value);
      limbs.forEach(({ move }, i) =>
        move(t, step, lift, baseLift, reach, i * 2 - 1 === play.waveSide ? wave : 0, beat, state, seat),
      );
    },
  };
}
