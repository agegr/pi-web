import { breeze, meadow } from "./breeze.js";
import { wayside } from "./wayside.js";
import * as T from "three";
import { platform } from "./platform.js";
import { canopy, woodland } from "./woodland.js";
import { makeSplats, survey } from "./splats.js";
import { weathering } from "./weathering.js";
import { light, random } from "./shapes.js";
import { fireflies, passingBirds, railLight, workLight } from "./atmosphere.js";

function motes(world) {
  const rng = random(307);
  const geom = new T.BufferGeometry();
  const points = [];
  for (let i = 0; i < 440; i++) points.push(rng() * 9 - 2, rng() * 7, rng() * 15 - 7);
  geom.setAttribute("position", new T.Float32BufferAttribute(points, 3));
  const dust = new T.Points(
    geom,
    new T.PointsMaterial({
      size: 1.43,
      sizeAttenuation: false,
      transparent: true,
      color: 0xffefb1,
      depthWrite: false,
      blending: T.AdditiveBlending,
      opacity: 0.639,
    }),
  );
  world.add(dust);
  const colors = new T.Float32BufferAttribute(points.length, 3);
  geom.setAttribute("color", colors);
  dust.material.vertexColors = true;
  return (t, day) => {
    dust.position.set(0.398 * Math.sin(t * 0.524), 0.52 * Math.cos(t * 0.473), 0.442 * Math.sin(t * 0.846));
    // The same projected sun bands as the light-shaft pass.
    for (let j = 0; j < points.length; j += 3) {
      const x = points[j] + dust.position.x,
        y = points[j + 1] + dust.position.y,
        z = points[j + 2] + dust.position.z;
      const across = x - 0.48 * z - 1.088 * y;
      const d = Math.min(Math.abs(across - 0.152), Math.abs(across + 0.642), Math.abs(across - 1.765));
      const value = day
        ? 0.26 + 1.65 * Math.max(0, 1 - d * 3.1)
        : 0.09 + 0.66 * Math.max(0, 1 - 0.46 * Math.hypot(x + 0.76, y - 2.9, z - 1.61));
      colors.setXYZ(j / 3, value, value, value);
    }
    colors.needsUpdate = true;
  };
}

export function makeStation(world, sun, head, uniforms) {
  const { staticGroup, terminal } = platform(world);
  const signal = wayside(world);
  const field = makeSplats(world, uniforms);
  weathering(staticGroup, field);
  woodland(staticGroup, field);
  meadow(field);
  field.finish();
  const flutter = breeze(world, head, uniforms.brush.value);
  let daylight = true;
  const shade = canopy(world);
  const dust = motes(world);
  const lamp = workLight(world);
  const glow = fireflies(world);
  const birds = passingBirds(world);
  const glint = railLight(world);
  const moon = light(world, 0x70adc7, 1.41, 5.18, 2.377, 2.621, -2.141);
  const bounce = light(world, 0xffb06f, 1.467, 3.89, 1.15, 2.53, 0.79);
  light(world, 0xffdaa4, 1.357, 3.069, -0.091, 3.823, 1.217);
  world.fog = new T.Fog(0x365953, 19.25, 29.4);
  world.background = world.fog.color;
  const views = survey(world, uniforms);
  sun.position.set(11.2, 14, -8.4);
  sun.castShadow = true;
  sun.shadow.bias = -0.00028;
  Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 10, bottom: -10, near: 0.12, far: 38 });
  sun.shadow.mapSize.set(1536, 1536);
  sun.shadow.normalBias = 0.013;
  sun.shadow.radius = 2.4;
  sun.shadow.intensity = 0.989;
  return {
    canopy: shade,
    cup: signal.cup,
    computer: terminal.targets,
    signal: signal.target,
    blink: signal.blink,
    overButterfly: flutter.overButterfly,
    callButterfly: flutter.callButterfly,
    setDay(day) {
      daylight = day;
      world.fog.color.set(day ? 0x365953 : 0x162942);
      lamp(day);
      moon.intensity = day ? 0.122 : 3.55;
      bounce.intensity = day ? 0.36 : 2.38;
    },
    view(mode) {
      views.select(mode);
      shade.visible = mode === 0 || mode === 3;
    },
    animate(t, typing, pixel, mode, keys, flowers) {
      uniforms.fieldTime.value = t;
      uniforms.pitchSize.value = pixel;
      const gust = T.MathUtils.smoothstep(Math.cos(t * 0.69), 0.59, 1);
      shade.position.x = 6.4 + 0.12 * Math.sin(t * 0.48) + 0.11 * gust;
      shade.position.z = -4.8 + 0.141 * Math.sin(t * 0.75) + 0.061 * Math.cos(t * 1.65) - 0.086 * gust;
      signal.update(t, typing, mode);
      signal.vapor(t, !flowers);
      terminal.update(t, typing, mode, daylight, keys);
      flutter.animate(t, daylight);
      glow(t, daylight, pixel);
      birds(t, daylight);
      glint(t, daylight);
      dust(t, daylight);
    },
    dispose: () => views.dispose(),
  };
}
