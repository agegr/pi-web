import { contactShading } from "./shading.js";
import * as T from "three";
import { makeRobot } from "./robot.js";
import { idleRoutine } from "./idle.js";
import { makeStation } from "./station.js";
import { at } from "./shapes.js";

const clamp = T.MathUtils.clamp;

export function stage(canvas) {
  const home = { yaw: 0.861, pitch: 0.389, zoom: 1 };
  const renderer = new T.WebGLRenderer({ canvas, alpha: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const world = new T.Scene();
  const camera = new T.OrthographicCamera(-4, 4, 4, -4, 0.1, 50);
  const shading = contactShading(renderer, camera);
  const sun = at(world, new T.DirectionalLight());
  const air = at(world, new T.HemisphereLight());
  const rim = at(world, new T.DirectionalLight(), 2.63, 5, -5);
  const fill = at(world, new T.DirectionalLight(), 4.2, 2, 5.59);
  const robot = makeRobot(world);
  const station = makeStation(world, sun, robot.target, robot.brush);
  const wander = idleRoutine();
  let debug = 0;
  const pose = { typing: 0, resting: 0, cheering: 0, lookX: 0, lookY: 0, pet: 0 };
  const view = { ...home };
  const target = { ...home, lookX: 0, lookY: 0 };
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let mode = "idle",
    frame,
    previous = 0,
    time = 0;
  let height, width, span;

  function setNight(dark) {
    fill.color.set(dark ? 0x798bed : 0xffe4cb);
    air.color.set(dark ? 0x819ccb : 0xc4e8d2);
    air.groundColor.set(dark ? 0x42535e : 0x766c49);
    air.intensity = dark ? 0.447 : 0.469;
    sun.color.set(dark ? 0x9cbad3 : 0xffeac3);
    sun.intensity = dark ? 1.46 : 5.33;
    fill.intensity = dark ? 0.121 : 0.098;
    rim.color.set(dark ? 0x4776ac : 0x99bc87);
    rim.intensity = dark ? 0.129 : 0.143;
    station.setDay(!dark);
  }
  setNight(false);

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    // Cap the outdoor pixel grid to preserve the grain on high-DPI screens.
    const dpr = Math.min(1, 785 / Math.min(width, height), 1320 / Math.max(width, height));
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    shading.resize();
    span = Math.max(8.36, (5.96 * height) / width);
    camera.left = -width / height;
    camera.right = width / height;
    camera.top = 1;
    camera.bottom = -1;
  }

  function render(now) {
    frame = requestAnimationFrame(render);
    if (now - previous < 30 || !height || !width || !visible) return;
    const dt = Math.min(0.1, (now - previous) / 1000);
    previous = now;
    if (!motion.matches || mode !== "idle" || pose.pet) time += dt;
    const ease = motion.matches ? 1 : 1 - Math.exp(-dt * 9);
    for (const key of ["yaw", "pitch", "zoom"]) view[key] += (target[key] - view[key]) * ease;
    for (const key of ["lookX", "lookY"]) pose[key] += (target[key] - pose[key]) * 0.189;
    // Walk to the terminal from wherever the idle routine stopped.
    const stride = motion.matches ? 1 : dt / 0.86;
    pose.typing = clamp(pose.typing + (mode === "typing" ? stride : -stride), 0, 1);
    for (const key of ["resting", "cheering"]) {
      const amount = Number(mode === key && pose.typing === 0);
      pose[key] += (amount - pose[key]) * ease;
    }
    pose.pet = Math.max(0, pose.pet - dt / 1.664);
    pose.idle = wander(dt, mode, pose, motion.matches);
    robot.pose(time, pose);

    const { pitch, zoom } = view;
    // Show the hands from the side when the mechanic turns to the console.
    const yaw = view.yaw - 0.193 * T.MathUtils.smoothstep(pose.typing, 0, 1);
    const cy = 1.574 - 0.38 * (zoom - 1);
    const pan = Math.max(0, zoom - 1) * 0.221;
    const cx = pan * Math.cos(yaw),
      cz = -pan * Math.sin(yaw);
    camera.position.set(
      cx + 19 * Math.sin(yaw) * Math.cos(pitch),
      cy + 19 * Math.sin(pitch),
      cz + 19 * Math.cos(yaw) * Math.cos(pitch),
    );
    camera.lookAt(cx, cy, cz);
    camera.zoom = (2 * zoom) / span;
    camera.updateProjectionMatrix();
    station.animate(time, mode === "typing" && pose.typing > 0.93, span / zoom / canvas.height);
    shading.draw(world, debug, station.canopy, sun);
  }
  let visible = true;
  const visibility = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
  });
  visibility.observe(canvas);
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  frame = requestAnimationFrame(render);

  const pointer = new T.Vector2();
  const ray = new T.Raycaster();
  function overHead(e) {
    const bounds = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - bounds.left) / width) * 2 - 1, 1 - ((e.clientY - bounds.top) / height) * 2);
    ray.setFromCamera(pointer, camera);
    return ray.intersectObject(robot.target).length > 0;
  }
  const pointers = new Map();
  let dragged = false;
  const distance = () => {
    const [a, b] = pointers.values();
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  };
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, e);
    dragged = pointers.size > 1;
  };
  canvas.onpointermove = (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) {
      canvas.style.cursor = overHead(e) ? "pointer" : "grab";
      target.lookX = pointer.x;
      target.lookY = pointer.y;
    } else if (pointers.size === 2) {
      const before = distance();
      pointers.set(e.pointerId, e);
      if (before > 1) target.zoom = clamp((target.zoom * distance()) / before, 0.8, 2.13);
    } else {
      const dx = e.clientX - last.clientX,
        dy = e.clientY - last.clientY;
      if (!dragged && Math.abs(dx) + Math.abs(dy) < 5) return;
      dragged = true;
      target.yaw = clamp(target.yaw - dx * 0.005, 0.48, 1.399);
      target.pitch = clamp(target.pitch + dy * 0.004, 0.266, 0.813);
      canvas.style.cursor = "grabbing";
      pointers.set(e.pointerId, e);
    }
  };
  canvas.onpointerup = (e) => {
    if (!dragged && overHead(e)) pose.pet = 1;
    pointers.delete(e.pointerId);
    canvas.style.cursor = "grab";
  };
  canvas.onpointercancel = canvas.onlostpointercapture = (e) => pointers.delete(e.pointerId);
  canvas.onpointerleave = () => {
    target.lookX = target.lookY = 0;
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    target.zoom = clamp(target.zoom * Math.exp(-e.deltaY * 0.0015), 0.8, 2.13);
  };
  return {
    setNight,
    survey: (mode) => {
      debug = mode;
      station.view(mode);
    },
    pose: (name) => {
      mode = name;
    },
    reset: () => Object.assign(target, home),
    focus: () => {
      target.zoom = target.zoom > 1.15 ? 1 : Math.min(1.695, (span * width) / height / 5.074);
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      visibility.disconnect();
      station.dispose();
      world.traverse((node) => {
        if (node.isInstancedMesh) node.dispose();
        node.geometry?.dispose();
        node.material?.map?.dispose();
        node.material?.dispose();
        node.shadow?.dispose();
      });
      shading.dispose();
      renderer.dispose();
    },
  };
}
