import * as T from "three";
import { bench, clock, destination } from "./companion.js";

const hints = {
  head: "轻点看随机反应，左右揉头，上下伸缩",
  body: "轻点看随机反应",
  bench: "坐长椅",
  clock: "看看时间",
  flower: "摘一朵花",
  ground: "走到这里",
  computer: "敲键盘",
  signal: "试灯",
  butterfly: "呼唤蝴蝶",
};

// Ray tests use live joint positions. Increase the hit area of small moving
// objects on touch screens, without swallowing a tap on a neighbouring prop.
export function picking(camera, robot, station, gift, play) {
  const point = new T.Vector3();
  const floor = new T.Plane(new T.Vector3(0, 1, 0), -0.011);
  const benchBox = new T.Box3(
    new T.Vector3(bench.x - 0.511, 0, bench.z - 1.57),
    new T.Vector3(bench.x + 0.38, 1.36, bench.z + 1.57),
  );
  const dial = new T.Sphere(new T.Vector3().copy(clock), 0.78);
  const caster = new T.Raycaster();
  const ray = caster.ray;
  // Treat the limbs as part of the same tap target. Exclude floor shadows,
  // lights and decorative point clouds from the silhouette.
  const bodyMeshes = [];
  robot.body.traverse((part) => {
    if (part.isMesh && !part.material.transparent && !part.geometry.isInstancedBufferGeometry) bodyMeshes.push(part);
  });
  return (pointer, touch, pixel, free) => {
    caster.setFromCamera(pointer, camera);
    const pad = Math.min(0.147, (touch ? 8 : 2) * pixel);
    if (station.overButterfly(ray)) return { kind: "butterfly" };
    if (free) {
      if (play.kind === "invite" && gift.overSpark(ray)) return { kind: "head" };
      if (play.kind === "offer" && (gift.overSpark(ray) || gift.hit(ray, play, 0.279 + pad))) return { kind: "flower" };
      robot.target.localToWorld(point.set(0, 0.105, 0));
      const distance = ray.distanceToPoint(point);
      if (distance < 0.456 + pad || (distance < 1 && caster.intersectObject(robot.target).length))
        return { kind: "head" };
      robot.body.localToWorld(point.set(0, 0.941, 0));
      const toBody = ray.distanceToPoint(point);
      if (toBody < 0.454 + pad || (toBody < 1.7 && caster.intersectObjects(bodyMeshes, false).length))
        return { kind: "body" };
      if (!play.inHand && gift.hit(ray, play, 0.239 + pad)) return { kind: "flower" };
    }
    if (ray.intersectsSphere(station.signal)) return { kind: "signal" };
    if (caster.intersectObjects(station.computer, false).length) return { kind: "computer" };
    if (!free) return;
    if (ray.intersectsBox(benchBox)) return { kind: "bench" };
    if (ray.intersectsSphere(dial)) return { kind: "clock" };
    if (ray.intersectPlane(floor, point)) {
      const dest = destination(point);
      if (dest) return { kind: "ground", point: dest };
    }
  };
}

// Only a normal pointer-up completes a pet. A second finger cancels it
// before pinching, and neither finger can then tap.
export function gestures(canvas, { hit, tap, drag, orbit, zoom, look, release }) {
  const pointers = new Map();
  let press;
  const distance = () => {
    const [a, b] = pointers.values();
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  };
  function end(completed = false) {
    if (press?.gesture === "stroke" || press?.gesture === "stretch") release(completed);
    press = undefined;
    canvas.style.cursor = "grab";
  }
  canvas.onpointerdown = (e) => {
    if (e.button > 0) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, e);
    end();
    if (pointers.size !== 1) return;
    const target = hit(e);
    press = { target, x: e.clientX, y: e.clientY };
  };
  canvas.onpointermove = (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) {
      if (pointers.size) return;
      const hover = hit(e);
      canvas.style.cursor = hover ? "pointer" : "grab";
      const hint = hover?.hint ?? hints[hover?.kind] ?? "";
      if (canvas.title !== hint) canvas.title = hint;
      look();
      return;
    }
    const before = pointers.size === 2 ? distance() : 0;
    pointers.set(e.pointerId, e);
    if (before) return zoom(distance() / before);
    if (!press) return;
    const dx = e.clientX - press.x,
      dy = e.clientY - press.y;
    if (!press.gesture) {
      if (Math.hypot(dx, dy) < (e.pointerType === "touch" ? 9 : 5)) return;
      // Lock the first deliberate movement so a rub can cross the starting
      // point without briefly compressing the chassis or rotating the view.
      if (press.target?.kind === "head") {
        const kind = Math.abs(dx) > Math.abs(dy) ? "stroke" : "stretch";
        if (tap({ kind }) && press) press.gesture = kind;
      }
      if (!press) return;
      press.gesture ??= "orbit";
      canvas.style.cursor = "grabbing";
    }
    if (press.gesture === "orbit") orbit(e.clientX - last.clientX, e.clientY - last.clientY);
    else drag(press.gesture, dx, dy);
  };
  canvas.onpointerup = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (press?.target && !press.gesture) tap(press.target);
    end(true);
  };
  canvas.onpointercancel = canvas.onlostpointercapture = (e) => {
    if (pointers.delete(e.pointerId)) end();
  };
  canvas.onpointerleave = () => look(true);
  canvas.onwheel = (e) => {
    e.preventDefault();
    end();
    zoom(Math.exp(-e.deltaY * 0.0015));
  };
  return {
    cancel: end,
    dispose() {
      end();
      pointers.clear();
      canvas.onpointerup = canvas.onpointermove = canvas.onpointerdown = canvas.onpointercancel = null;
      canvas.onlostpointercapture = canvas.onwheel = canvas.onpointerleave = null;
    },
  };
}
