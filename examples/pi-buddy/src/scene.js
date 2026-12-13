import { contactShading } from "./shading.js";
import * as T from "three";
import { makeRobot } from "./robot.js";
import { companion, waveSeconds } from "./companion.js";
import { gestures, picking } from "./interaction.js";
import { gifts } from "./gifts.js";
import { advancePosture, idleCamera } from "./idle.js";
import { makeStation } from "./station.js";
import { at } from "./shapes.js";
import { splatUniforms } from "./splats.js";

const clamp = T.MathUtils.clamp;
const home = { yaw: 0.861, pitch: 0.389, zoom: 0.875 };
const zoomLimit = (zoom) => clamp(zoom, 0.54, 2.13);
const radius = 19;

export function stage(canvas, onTap, onActivity) {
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
  const field = splatUniforms();
  const robot = makeRobot(world, field);
  const buddy = companion();
  const gift = gifts(world, robot);
  const station = makeStation(world, sun, robot.target, field);
  station.cup.localToWorld(gift.cup.set(0, 0.429, 0));
  let manual = false,
    follow = 0,
    activity = "";
  let debug = 0;
  const pose = {
    play: buddy.play,
    stem: gift.stem,
    cup: gift.cup,
    typing: 0,
    sitting: 0,
    bowing: 0,
    bowTime: 0,
    waiting: 0,
    failed: 0,
    keys: 0,
    lookX: 0,
    lookY: 0,
    pet: 0,
  };
  const view = { ...home };
  const target = { ...home, lookX: 0, lookY: 0 };
  const drift = idleCamera(home, target);
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let mode = "idle",
    frame,
    previous = 0,
    time = 0;
  let height, width, span;

  function setNight(dark) {
    fill.color.set(dark ? 0x829edf : 0xffe4cb);
    air.color.set(dark ? 0x7496dc : 0xc4e8d2);
    air.groundColor.set(dark ? 0x3b506b : 0x766c49);
    air.intensity = dark ? 0.52 : 0.466;
    sun.color.set(dark ? 0x87b6f9 : 0xffeac3);
    sun.intensity = dark ? 1.39 : 4.89;
    fill.intensity = dark ? 0.14 : 0.15;
    rim.color.set(dark ? 0x78abec : 0xffcc82);
    rim.intensity = dark ? 0.28 : 0.225;
    field.daylight.value = dark ? 0 : 1;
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
    if (!motion.matches || mode !== "idle" || pose.pet || buddy.active) time += dt;
    const ease = motion.matches ? 1 : 1 - Math.exp(-dt * 9);
    drift.advance(dt, mode === "idle" && !debug && !motion.matches && !pose.pet && !buddy.active);
    for (const key of ["yaw", "pitch", "zoom"]) view[key] += (target[key] - view[key]) * ease;
    for (const key of ["lookX", "lookY"]) pose[key] += (target[key] - pose[key]) * 0.189;
    const comingBack = buddy.update(dt, mode, pose, motion.matches, !manual && !debug);
    const kind = mode === "idle" && !debug ? buddy.play.kind : "";
    if (activity !== kind) {
      activity = kind;
      onActivity?.(activity);
    }
    pose.viewer = view.yaw;
    const working = advancePosture(pose, comingBack ? "idle" : mode, dt, motion.matches);
    pose.keys += dt * (mode === "tool" ? 23 : mode === "compacting" ? 7 : 14.7);
    for (const key of ["waiting", "failed"]) {
      const amount = Number(mode === key && !comingBack && !pose.typing && !pose.sitting);
      pose[key] += (amount - pose[key]) * ease;
    }
    pose.pet = Math.max(0, pose.pet - dt / waveSeconds);
    robot.pose(time, pose);
    gift.animate(time, dt, buddy.play);

    const { zoom } = view;
    const extent = span / zoom;
    // In a tall panel the lower edge of the orthographic near plane can
    // cut through the embankment. Keep it above the foreground as we back out.
    const pitch = Math.max(view.pitch, Math.atan((extent / 2 - 0.8) / (radius - 1)));
    // Show the hands from the side when the mechanic turns to the console.
    const yaw = view.yaw - 0.193 * T.MathUtils.smoothstep(pose.typing, 0, 1);
    const cy = 1.574 - 0.38 * (zoom - 1);
    const pan = Math.max(0, zoom - 1) * 0.221;
    // Track trips to the ends of the platform, without changing the selected orbit or zoom.
    const dz = robot.body.position.z;
    follow += (Math.min(0, dz + 1.45) + Math.max(0, dz - 1.65) - follow) * ease;
    const cx = pan * Math.cos(yaw),
      cz = follow - pan * Math.sin(yaw);
    camera.position.set(
      cx + radius * Math.sin(yaw) * Math.cos(pitch),
      cy + radius * Math.sin(pitch),
      cz + radius * Math.cos(yaw) * Math.cos(pitch),
    );
    camera.lookAt(cx, cy, cz);
    camera.zoom = 2 / extent;
    camera.updateProjectionMatrix();
    station.animate(time, working && pose.typing > 0.93, extent / canvas.height, mode, pose.keys, pose.play.flowers);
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
  const pick = picking(camera, robot, station, gift, buddy.play);
  const pixel = () => span / view.zoom / height;
  const inputs = gestures(canvas, {
    hit(e) {
      const bounds = canvas.getBoundingClientRect();
      pointer.set(((e.clientX - bounds.left) / width) * 2 - 1, 1 - ((e.clientY - bounds.top) / height) * 2);
      if (debug === 1) return;
      const selected = pick(pointer, e.pointerType === "touch", pixel(), mode === "idle" || mode === "sitting");
      if (selected && buddy.play.kind === "offer" && ["head", "body", "flower"].includes(selected.kind))
        return { kind: "flower", hint: "收下小花" };
      return selected;
    },
    look(left) {
      target.lookX = left ? 0 : pointer.x;
      target.lookY = left ? 0 : pointer.y;
    },
    tap({ kind, point }) {
      onTap(kind);
      if (kind === "butterfly") station.callButterfly(time, motion.matches);
      else if (kind === "signal") {
        station.blink(time);
        if (mode === "idle") pose.pet = 1;
      } else if (mode === "idle" && kind !== "computer") {
        if (buddy.act(kind, point) === false) return false;
        if (kind === "ground") gift.mark(point);
        pose.pet = 0;
        return true;
      }
      return false;
    },
    drag(kind, dx, dy) {
      // Convert projected screen height to world units along the station's vertical axis.
      buddy.drag(pixel() * (kind === "stretch" ? -dy / camera.matrixWorld.elements[5] : dx));
    },
    release: buddy.release,
    orbit(dx, dy) {
      drift.hold();
      target.yaw = clamp(target.yaw - dx * 0.005, 0.48, 1.399);
      target.pitch = clamp(target.pitch + dy * 0.004, 0.266, 0.813);
    },
    zoom(scale) {
      drift.hold();
      target.zoom = zoomLimit(target.zoom * scale);
    },
  });
  return {
    setNight,
    reducedMotion: () => motion.matches,
    survey: (mode) => {
      debug = mode;
      station.view(mode);
    },
    pose: (name, pinned = false) => {
      manual = pinned;
      if (name !== "idle") {
        inputs.cancel();
        pose.pet = 0;
      }
      mode = name;
      if (name === "bowing") pose.bowTime = 0;
    },
    reset: drift.reset,
    focus: () => {
      drift.hold();
      target.zoom = target.zoom > 1.15 ? home.zoom : Math.min(1.695, (span * width) / height / 5.074);
    },
    dispose() {
      cancelAnimationFrame(frame);
      inputs.dispose();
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
