import { breeze, meadow } from "./breeze.js";
import { wayside } from "./wayside.js";
import * as T from "three";
import { platform } from "./platform.js";
import { canopy, woodland } from "./woodland.js";
import { makeSplats, survey } from "./splats.js";
import { weathering } from "./weathering.js";
import { light, random } from "./shapes.js";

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
  return (t) => {
    dust.position.set(0.398 * Math.sin(t * 0.524), 0.52 * Math.cos(t * 0.473), 0.442 * Math.sin(t * 0.846));
  };
}

export function makeStation(world, sun, head, brush) {
  const uniforms = {
    fieldTime: { value: 0 },
    fieldView: { value: 0 },
    pitchSize: { value: 0.013 },
    brush: { value: brush },
  };
  const { staticGroup, terminal } = platform(world);
  const signal = wayside(world);
  const field = makeSplats(world, uniforms);
  weathering(staticGroup, field);
  woodland(staticGroup, field);
  meadow(field);
  const cloud = field.finish();
  const flutter = breeze(world, head, brush);
  let daylight = true;
  const shade = canopy(world);
  const dust = motes(world);
  const pilot = light(world, 0xff963f, 1.12, 3.402, -0.557, 2.931, 0.513);
  const moon = light(world, 0x70adc7, 1.41, 5.18, 2.377, 2.621, -2.141);
  const relay = light(world, 0xe7c88b, 1.467, 3.387, -0.328, 3.836, -1.333);
  light(world, 0xffdaa4, 1.357, 3.069, -0.091, 3.823, 1.217);
  world.background = new T.Color(0x34483a);
  world.fog = new T.Fog(0x34483a, 19.7, 30.25);
  const views = survey(world, cloud, uniforms);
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
    computer: terminal.targets,
    signal: signal.target,
    blink: signal.blink,
    overButterfly: flutter.overButterfly,
    callButterfly: flutter.callButterfly,
    setDay(day) {
      daylight = day;
      world.fog.color.set(day ? 0x385548 : 0x1f3543);
      pilot.intensity = day ? 0.728 : 2.51;
      moon.intensity = day ? 0.122 : 3.071;
      relay.intensity = day ? 1.182 : 0.751;
    },
    view(mode) {
      views.select(mode);
      shade.visible = mode === 0 || mode === 3;
    },
    animate(t, typing, pixel, mode) {
      uniforms.fieldTime.value = t;
      uniforms.pitchSize.value = pixel;
      shade.position.z = -4.8 + 0.073 * Math.sin(t * 0.75) + 0.033 * Math.cos(t * 1.65);
      signal.update(t, typing, mode);
      terminal.update(t, typing, mode);
      flutter.animate(t, daylight);
      dust(t);
    },
    dispose: () => views.dispose(),
  };
}
