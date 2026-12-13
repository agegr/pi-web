import * as T from "three";
import {
  PI,
  batch,
  bitmap,
  block,
  cable,
  drum,
  flat,
  footprint,
  group,
  halo,
  mesh,
  picture,
  random,
  rect,
} from "./shapes.js";
import { consoleFrame } from "./terminal.js";

const rust = 0x764126,
  iron = 0x26322b,
  straw = 0xb5a372,
  enamel = 0xceccb0;

function steam(cup) {
  const rows = 18;
  const veil = bitmap(32, 64, (ctx) => {
    for (let i = 0; i < 32; i++) {
      ctx.globalAlpha = Math.sin((i / 31) * PI) ** 2;
      ctx.fillStyle = "#ffefd3";
      ctx.fillRect(i, 0, 1, 64);
    }
  });
  const wisps = [0, 1].map(() => {
    const material = new T.MeshBasicMaterial({
      map: veil,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      blending: T.AdditiveBlending,
    });
    const ribbon = mesh(cup, new T.PlaneGeometry(1, 1, 1, rows), material);
    ribbon.frustumCulled = false;
    return ribbon;
  });
  return (t, empty) => {
    wisps.forEach((wisp, i) => {
      const age = ((t + 2.45 * i) % 8.74) / 3.64;
      wisp.visible = empty && age < 1;
      if (!wisp.visible) return;
      wisp.material.opacity = 0.15 * Math.sin(age * PI);
      const positions = wisp.geometry.attributes.position;
      for (let j = 0; j <= rows; j++) {
        const u = j / rows;
        const bend = Math.sin(7.1 * u - 3 * t) * (0.012 + u * 0.069);
        const width = (0.026 + u * 0.119) * Math.sin(PI * u) ** 0.54;
        const x = 0.048 * i - 0.02 + bend + u * u * 0.104;
        const y = 0.252 + 0.48 * age * age + u * (0.31 + 0.33 * age);
        positions.setXYZ(2 * j, x - width, y, bend * 0.53);
        positions.setXYZ(2 * j + 1, x + width, y, bend * 0.53);
      }
      positions.needsUpdate = true;
    });
  };
}

function accessories(parent) {
  const desk = group(parent, consoleFrame.x, 0, consoleFrame.z);
  desk.rotation.y = consoleFrame.yaw;
  const cup = group(desk, consoleFrame.cupX, consoleFrame.deskTop, consoleFrame.cupZ);
  drum(cup, enamel, 0.123, 0.262, 0, 0.133, 0, 24);
  drum(cup, 0x1e3536, 0.134, 0.032, 0, 0.255, 0, 24);
  drum(cup, 0x4b3926, 0.111, 0.009, 0, 0.271, 0, 24);
  drum(cup, 0x324b46, 0.126, 0.022, 0, 0.037, 0, 24);
  cable(cup, enamel, 0.024, [
    [-0.101, 0.207, 0],
    [-0.206, 0.214, 0],
    [-0.23, 0.119, 0],
    [-0.097, 0.057, 0],
  ]);
  const kit = group(parent, 0.498, 0.036, 2.338);
  footprint(kit, 1.49, 0.89).position.y = -0.024;
  kit.rotation.y = 1.146;
  block(kit, 0x703d24, 0.86, 0.314, 0.443, 0, 0.16, 0);
  block(kit, 0x301f18, 0.89, 0.03, 0.451, 0, 0.29, 0);
  block(kit, 0x904f31, 0.885, 0.111, 0.459, 0, 0.36, 0);
  for (const s of [-1, 1]) {
    block(kit, iron, 0.055, 0.42, 0.468, s * 0.304, 0.21, 0);
    block(kit, straw, 0.083, 0.135, 0.046, s * 0.304, 0.297, 0.242);
  }
  cable(kit, iron, 0.029, [
    [-0.167, 0.399, 0],
    [-0.151, 0.509, 0],
    [0.135, 0.509, 0],
    [0.149, 0.399, 0],
  ]);
  for (let i = 0; i < 6; i++) {
    const x = 0.579 + i * 0.104,
      z = 1.736 + Math.sin(i * 2.6) * 0.314;
    drum(parent, i % 2 ? rust : iron, 0.067, 0.051, x, 0.056, z, 6);
    drum(parent, 0x1e2118, 0.035, 0.053, x, 0.058, z, 12);
  }
  return { vapor: steam(cup), cup };
}

function instruments(parent) {
  const panel = group(parent, -1.575, 3.009, 2.002);
  panel.rotation.y = 1.362;
  block(panel, 0x3f4939, 0.744, 0.853, 0.329);
  const face = bitmap(96, 96, (c) => {
    rect(c, "#322b21", 0, 0, 96, 96);
    c.fillStyle = "#c0b680";
    c.beginPath();
    c.arc(48, 48, 45, 0, PI * 2);
    c.fill();
    c.translate(48, 48);
    for (let i = -10; i <= 10; i++) {
      c.save();
      c.rotate(i * 0.206);
      rect(c, i >= 6 ? "#863515" : "#392e1f", -1, -42, i % 5 ? 2 : 4, i % 5 ? 6 : 11);
      c.restore();
    }
    c.rotate(-0.64);
    rect(c, "#372b1f", -2, -32, 4, 41);
  });
  drum(panel, 0x231e16, 0.328, 0.133, 0, 0.038, 0.177, 24).rotation.x = PI / 2;
  mesh(panel, new T.CircleGeometry(0.279, 32), new T.MeshLambertMaterial({ map: face }), 0, 0.04, 0.246);
  drum(panel, iron, 0.03, 0.058, 0, 0.038, 0.253).rotation.x = PI / 2;
  const plate = group(parent, -1.855, 1.24, 2.937);
  plate.rotation.y = 1.297;
  plate.rotation.z = -0.048;
  block(plate, 0x9c8857, 0.568, 0.503, 0.087);
  const warning = bitmap(58, 50, (c, w, h) => {
    rect(c, "#b49b55", 0, 0, w, h);
    c.strokeStyle = "#302f23";
    c.lineWidth = 4;
    c.stroke(new Path2D("M29 6 L52 43 H6 Z"));
    c.fillStyle = "#302f23";
    c.fill(new Path2D("M31 13 L19 29 H28 L25 40 L39 23 H30 Z"));
    const rng = random(523);
    for (let i = 0; i < 310; i++) rect(c, i % 2 ? "#7747279a" : "#adb38a7a", rng() * w, rng() * h, 2, 1);
  });
  picture(plate, warning, 0.553, 0.486, 0, 0, 0.045, true);
}

function semaphore(parent) {
  const signal = group(parent, -0.324, 0, -3.664);
  signal.rotation.y = 0.394;
  signal.scale.setScalar(0.778);
  drum(signal, iron, 0.094, 3.317, 0, 1.633, 0);
  for (let j = 0; j < 4; j++) drum(signal, j % 2 ? straw : rust, 0.097, 0.26, 0, 0.851 + j * 0.267, 0);
  block(signal, iron, 0.542, 1.026, 0.365, 0, 2.874, 0);
  drum(signal, iron, 0.272, 0.361, 0, 3.364, 0, 24).rotation.x = PI / 2;
  const lamps = [];
  for (let j = 0; j < 2; j++) {
    const y = 3.192 - 0.51 * j;
    const tint = j ? 0xc5f78e : 0xff6024;
    drum(signal, 0x191c19, 0.229, 0.206, 0, y, 0.225, 24).rotation.x = PI / 2;
    const glass = flat(tint);
    drum(signal, glass, 0.142, 0.051, 0, y, 0.338, 24).rotation.x = PI / 2;
    const hood = new T.CylinderGeometry(0.238, 0.238, 0.412, 20, 1, true, -PI * 0.5, PI);
    const visor = mesh(signal, hood, new T.MeshLambertMaterial({ color: iron, side: T.DoubleSide }), 0, y, 0.331);
    visor.rotation.x = -PI / 2;
    const flare = halo(signal, tint, 0.979, 0.562, 0, y, 0.448);
    lamps.push((power) => {
      glass.color.set(tint).multiplyScalar(0.017 + power);
      flare.material.opacity = 0.667 * power;
    });
  }
  for (let i = 0; i < 4; i++) {
    const x = -2.713 - i * 2.65,
      z = -6.881 - i * 0.676;
    drum(parent, 0x453b2b, 0.127, 6.855, x, 3.3, z);
    block(parent, 0x483d28, 0.194, 0.14, 2.436, x, 5.116, z);
    for (let j = -1; j <= 1; j++) {
      const a = z + 0.818 * j;
      drum(parent, 0x536150, 0.109, 0.28, x, 5.286, a);
      cable(parent, iron, 0.026, [
        [x, 5.398, a],
        [x - 1.33, 4.987, a - 0.349],
        [x - 2.65, 5.398, a - 0.676],
      ]);
    }
  }
  const target = new T.Sphere(signal.localToWorld(new T.Vector3(0, 2.935, 0.31)), 0.43);
  let testStart = -10;
  function update(t, typing, mode) {
    const flicker = t % 13.19;
    const outage = (flicker > 6.14 && flicker < 6.212) || (flicker > 6.313 && flicker < 6.452);
    const age = t - testStart;
    const blink = age < 1.6 ? 0.5 - 0.5 * Math.cos(age * Math.PI * 2.5) : 0;
    const red = mode === "waiting" ? 0.63 + 0.51 * Math.sin(4 * t) : outage ? 0 : 0.613 + 0.063 * Math.sin(t * 2.331);
    const green = mode === "tool" ? 0.8 + 0.34 * Math.sin(9 * t) : 0.95;
    lamps[0](typing ? 0 : red * (1 - blink));
    lamps[1](typing ? green + 0.55 * blink : blink);
  }
  return {
    target,
    update,
    blink: (t) => {
      testStart = t;
    },
  };
}

function ballast(parent) {
  const rng = random(7663);
  const dark = 0x241d16;
  for (let i = -16; i <= 16; i++) {
    const z = i * 0.639;
    for (let k = 0; k < 2; k++) {
      const x = 3.56 + 0.84 * rng();
      block(
        parent,
        dark,
        0.23 + 0.719 * rng(),
        0.005,
        0.011 + rng() * 0.016,
        x,
        -0.262,
        z + (rng() - 0.5) * 0.194,
      ).rotation.y = (rng() - 0.5) * 0.153;
    }
    for (const x of [3.269, 3.566, 4.763, 5.065]) {
      block(parent, 0x72533d, 0.109, 0.026, 0.119, x, -0.223, z);
      block(parent, 0x89734f, 0.046, 0.012, 0.041, x, -0.171, z);
    }
  }
  for (const [x, z, r, y] of [
    [2.072, 1.522, 0.365, 0.014],
    [0.657, 1.187, 0.246, 0.013],
    [4.08, 2.881, 0.61, -0.338],
    [4.56, -0.312, 0.43, -0.337],
  ]) {
    const outline = new T.Shape();
    for (let i = 0; i < 33; i++) {
      const a = (i * 2 * PI) / 32;
      const d = r * (0.84 + rng() * 0.24 + 0.12 * Math.cos(a * 5));
      const u = Math.cos(a) * d,
        v = Math.sin(a) * d * 0.335;
      if (i === 0) outline.moveTo(u, v);
      else outline.lineTo(u, v);
    }
    const water = mesh(
      parent,
      new T.ShapeGeometry(outline),
      new T.MeshPhongMaterial({ color: 0x495243, specular: 0xb2bc9c, shininess: 67 }),
      x,
      y,
      z,
    );
    water.rotation.x = -PI / 2;
    water.castShadow = false;
    for (let i = 0; i < 6; i++)
      block(
        parent,
        0x8a9071,
        r * rng() * 0.414,
        0.003,
        0.014,
        x + (rng() - 0.5) * r,
        y + 0.003,
        z + (rng() - 0.5) * 0.366 * r,
      );
  }
  for (let i = 0; i < 264; i++) {
    const x = rng() * 2.517,
      z = (rng() - 0.5) * 10;
    const size = 0.016 + rng() ** 3 * 0.084;
    const rock = block(
      parent,
      [0x4c4736, 0x6e6552, 0x383a28, 0x614831][i % 4],
      size,
      0.024 + size * 0.176,
      size * 0.661,
      x,
      0.016,
      z,
    );
    rock.rotation.y = rng() * PI;
  }
}

export function wayside(world) {
  const fixtures = group(world);
  ballast(fixtures);
  const { cup, vapor } = accessories(fixtures);
  instruments(fixtures);
  const signal = semaphore(fixtures);
  batch(fixtures);
  return { ...signal, vapor, cup };
}
