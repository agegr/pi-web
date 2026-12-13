import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { PI, bitmap, block, drum, flat, group, halo, light, mesh, rect } from "./shapes.js";
import { teletype } from "./teletype.js";

// The keyboard and the mechanic both use this frame. +Z points at the operator.
export const consoleFrame = { x: -0.473, z: 0.599, yaw: 1.346, deskTop: 0.954, cupX: -1.123, cupZ: 0.532 };
const biscuit = 0xe2d6b9,
  dark = 0x211a13;

function rounded(p, paint, w, h, d, r, ...position) {
  const part = mesh(p, new RoundedBoxGeometry(w, h, d, 2, r), paint, ...position);
  if (paint === biscuit) {
    // Compress the sunlit enamel before the 8-bit colour buffer clips it.
    part.material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `
        float peak = max(outgoingLight.r,max(outgoingLight.g,outgoingLight.b));
        float over = max(0., peak - 0.43);
        outgoingLight *= (peak - over + over/(1. + 2.6*over)) / max(peak, 0.0001);
        #include <opaque_fragment>
      `,
      );
    };
  }
  return part;
}

// The dark curved glass catches light from the canopy. Only the typing
// pose energizes the phosphor layer on top of it.
function tube(face) {
  const map = bitmap(256, 152, (c, w, h) => {
    const glass = c.createRadialGradient(108, 72, 5, 108, 72, 147);
    glass.addColorStop(0, "#374841");
    glass.addColorStop(0.73, "#223632");
    glass.addColorStop(1, "#151b18");
    c.fillStyle = glass;
    c.fillRect(0, 0, w, h);
    const reflection = c.createLinearGradient(0, 0, 0, 86);
    reflection.addColorStop(0, "#80907d00");
    reflection.addColorStop(0.24, "#afbab025");
    reflection.addColorStop(1, "#799c8800");
    c.fillStyle = reflection;
    c.fillRect(0, 0, w, h);
  });
  const glass = new T.PlaneGeometry(1.373, 0.788, 48, 28);
  const p = glass.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i) / 0.6865,
      v = p.getY(i) / 0.394;
    p.setXYZ(i, p.getX(i) * (1 - 0.035 * v ** 8), p.getY(i) * (1 - 0.062 * u ** 8), 0.046 * (1 - u * u) * (1 - v * v));
  }
  glass.computeVertexNormals();
  const material = new T.MeshPhongMaterial({ map, specular: 0x5c675d, shininess: 29 });
  mesh(face, glass, material, 0, 0, 0.062);
  const phosphor = bitmap(256, 152, () => {});
  phosphor.minFilter = T.LinearMipmapLinearFilter;
  phosphor.magFilter = T.LinearFilter;
  phosphor.generateMipmaps = true;
  const c = phosphor.image.getContext("2d");
  // Inspection swaps the mesh's material. Animate the phosphor itself even
  // while a normal or neutral material is being displayed.
  const phosphorPaint = new T.MeshBasicMaterial({ map: phosphor });
  const screen = mesh(face, glass, phosphorPaint, 0, 0, 0.064);
  const aura = halo(face, 0xffae22, 1.714, 0.199, 0, 0, 0.138);
  const glow = light(face, 0xff9e39, 0.864, 2.287, 0, 0.046, 0.374);
  const bg = c.createRadialGradient(132, 78, 5, 132, 78, 154);
  bg.addColorStop(0, "#46280c");
  bg.addColorStop(1, "#140f0b");
  const feed = teletype();
  return (t, typing, mode, day, keys) => {
    screen.visible = aura.visible = glow.visible = typing;
    const text = feed(t, typing && mode !== "compacting" ? keys : undefined);
    if (!typing) return;
    const pulse = 0.97 + 0.023 * Math.sin(9.7 * t) + 0.014 * Math.sin(16.2 * t);
    phosphorPaint.color.setScalar(pulse);
    glow.intensity = (day ? 0.85 : 2.12) * pulse;
    aura.material.opacity = (day ? 0.175 : 0.26) * pulse;
    const phase = t * 15;
    c.fillStyle = bg;
    c.fillRect(0, 0, 256, 152);
    c.fillStyle = "#ffdc3d";
    c.shadowBlur = 6;
    c.shadowColor = "#ff9900";
    c.font = "bold 17px monospace";
    c.fillText("PI / STATION 07", 14, 26);
    if (!text) {
      c.fillText("$ ARCHIVE", 14, 56);
      // A looping tape transfer, without pretending to know a percentage.
      for (let i = 0; i < 11; i++) {
        const inset = Math.abs(i - 5) * (1 + Math.sin(t * 3));
        c.fillRect(18 + 20 * i, 79 + inset, 14, 38 - 2 * inset);
      }
    } else {
      c.save();
      c.beginPath();
      c.rect(9, 33, 238, 109);
      c.clip();
      c.shadowBlur = 4;
      c.font = "bold 19px monospace";
      text.lines.forEach((row, i) => {
        const y = Math.round(50 + (i - 1 + text.offset) * 22);
        const prompt = row.startsWith("$");
        c.fillStyle = prompt ? "#ffe867" : "#ffb636";
        c.fillText(row, 14, y);
        if (prompt && i === text.lines.length - 1 && t % 0.77 < 0.57) {
          c.fillRect(15 + c.measureText(row).width, y - 14, 9, 15);
        }
      });
      c.restore();
    }
    for (let i = 0; i < 7; i++) {
      const h = 6 + Math.sin(0.57 * phase + i) * 4;
      c.fillRect(196 + i * 6, 25 - h, 4, h);
    }
    c.shadowBlur = 0;
    rect(c, "#ffe5811b", 0, (phase * 2) % 160, 256, 7);
    for (let y = 0; y < 152; y += 4) rect(c, "#210f018f", 0, y, 256, 1);
    for (const x of [18, 155]) {
      rect(c, "#fff3bb4a", x, 8, 35, 3);
      rect(c, "#ffefd421", x + 4, 11, 30, 3);
    }
    phosphor.needsUpdate = true;
  };
}

function fittings(face) {
  rounded(face, dark, 1.58, 0.933, 0.081, 0.04, 0, 0, 0.018);
  rounded(face, 0x191b16, 1.415, 0.814, 0.044, 0.021, 0, 0, 0.038);
  block(face, dark, 0.102, 0.053, 0.019, -0.711, -0.515, 0.021);
  block(face, 0x664831, 0.049, 0.055, 0.035, -0.693, -0.515, 0.04);
  block(face, flat(0xffb023), 0.022, 0.018, 0.014, -0.61, -0.514, 0.024);
  drum(face, 0x4a3827, 0.046, 0.079, 0.741, -0.507, 0.043, 16).rotation.x = PI / 2;
  block(face, biscuit, 0.012, 0.033, 0.008, 0.744, -0.491, 0.085).rotation.z = -0.34;
}

// A sloping deck means both the case and key travel follow the same pitch.
function keyboard(a) {
  const deck = group(a, 0, 1.23, 0.734);
  deck.rotation.x = 0.307;
  const base = rounded(deck, biscuit, 1.75, 0.13, 0.899, 0.044, 0, -0.064, 0);
  block(deck, 0x615545, 1.433, 0.025, 0.469, 0, 0.005, 0.044);
  const caps = group(deck);
  function cap(x, z, color, w = 0.088) {
    block(caps, color, w + 0.006, 0.047, 0.081, x, 0.039, z);
    block(caps, color, w - 0.009, 0.026, 0.07, x, 0.068, z);
  }
  for (let row = 0; row < 4; row++) {
    for (let j = 0; j < 14; j++) {
      const x = (j - 6.5) * 0.099 + (row % 2 ? 0.009 : -0.009);
      const z = -0.133 + row * 0.101;
      cap(x, z, (j + row) % 3 ? 0x241e19 : 0x362f28);
      block(caps, 0xbdb196, 0.021 + (j % 3) * 0.006, 0.004, 0.011, x, 0.082, z - 0.006);
    }
  }
  cap(0, 0.267, dark, 0.743);
  for (const s of [-1, 1]) {
    cap(s * 0.494, 0.267, 0xc5411a, 0.164);
    cap(s * 0.658, 0.267, dark);
  }
  for (let i = 0; i < 4; i++) cap(-0.251 + i * 0.17, -0.24, 0x674933, 0.151);
  cap(-0.64, -0.24, 0xc2b492);
  cap(-0.535, -0.24, 0xc2b492);
  return base;
}

export function terminal(a) {
  rounded(a, 0x3c4239, 1.71, 0.094, 1.786, 0.037, 0, 0.998, 0.24);
  rounded(a, biscuit, 1.747, 0.127, 1.81, 0.052, 0, 1.077, 0.238);
  const chassis = rounded(a, biscuit, 1.75, 1.391, 1.009, 0.058, 0, 1.749, -0.208);
  // Rake only the front of the shell so the rear panel remains plumb.
  const geo = chassis.geometry;
  const v = geo.attributes.position;
  for (let i = 0; i < v.count; i++) {
    if (v.getZ(i) > 0) v.setZ(i, v.getZ(i) - v.getY(i) * 0.175);
  }
  geo.computeVertexNormals();
  const face = group(a, 0, 1.899, 0.277);
  face.rotation.x = -Math.atan(0.175);
  for (let i = 0; i < 11; i++) {
    block(a, 0x5f5749, 0.009, 0.274, 0.021, -0.877, 1.815, -0.583 + 0.04 * i);
    block(a, 0x817361, 0.032, 0.008, 0.164, -0.753 + 0.067 * i, 2.447, -0.455);
  }
  block(a, 0x907b5a, 0.006, 1.266, 0.009, -0.878, 1.746, 0.042).rotation.x = -0.172;
  fittings(face);
  return { targets: [chassis, keyboard(a)], update: tube(face) };
}
