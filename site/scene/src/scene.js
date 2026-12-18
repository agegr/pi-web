// The home page's scene: the Pi Web icon in 3D and a big pixel pointer that
// plays with the real one. The big pointer glides after the mouse, leans into
// its motion and leaves a short trail of pixels; it presses and sends out a
// ring wherever the page is clicked, turns into a hand over links and buttons,
// and, left alone, wanders around the icon and taps it. The icon watches it.
// It is drawn small and scaled up with crisp pixels; a last pass outlines it
// from the depth buffer and maps every pixel to a fixed palette with ordered
// dithering, so it reads as pixel art.
import * as T from "three";

const BG = "#f7f7f7"; // the page's background
const PALETTE = [
  // the page's greys
  BG, "#ececec", "#dcdcdc", "#c6c8ca", "#a4a9ad", "#7b8186", "#4f5559", "#2a2f33", "#ffffff",
  // the icon's teal, from shadow to highlight
  "#142a30", "#1c363d", "#24464f", "#2f5862", "#3e6c77", "#5a8792", "#86aab2",
  // the π, white with a cool shade
  "#e6ecee", "#cfd9dc",
  // the trail and the ring: the app's blue, and green
  "#245bce", "#9db8ea", "#3c9a63", "#cfe8d6",
];
const PIXEL_ROWS = 220; // the height of the drawing in pixels

const post = {
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `
    precision highp float;
    uniform sampler2D tColor;
    uniform sampler2D tDepth;
    uniform vec2 size;
    uniform vec3 bg;
    uniform vec3 palette[${PALETTE.length}];
    uniform float near;
    uniform float far;
    varying vec2 vUv;

    float depthAt(vec2 uv) {
      float z = texture2D(tDepth, uv).x * 2.0 - 1.0;
      return 2.0 * near * far / (far + near - z * (far - near));
    }
    vec3 toSrgb(vec3 c) {
      return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
    }
    float bayer(vec2 p) {
      int i = int(mod(p.x, 4.0)) + int(mod(p.y, 4.0)) * 4;
      float m[16];
      m[0]=0.;m[1]=8.;m[2]=2.;m[3]=10.;m[4]=12.;m[5]=4.;m[6]=14.;m[7]=6.;
      m[8]=3.;m[9]=11.;m[10]=1.;m[11]=9.;m[12]=15.;m[13]=7.;m[14]=13.;m[15]=5.;
      for (int k = 0; k < 16; k++) if (k == i) return m[k] / 16.0 - 0.47;
      return 0.0;
    }
    void main() {
      vec4 c = texture2D(tColor, vUv);
      if (c.a < 0.004) { gl_FragColor = vec4(bg, 1.0); return; }
      vec3 col = toSrgb(c.rgb) + bg * (1.0 - c.a);

      // Outline: darken where the depth jumps to a farther neighbour.
      vec2 px = 1.0 / size;
      float d = depthAt(vUv);
      float edge = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 o = k == 0 ? vec2(px.x, 0.0) : k == 1 ? vec2(-px.x, 0.0) : k == 2 ? vec2(0.0, px.y) : vec2(0.0, -px.y);
        float n = texture2D(tColor, vUv + o).a < 0.5 ? far : depthAt(vUv + o);
        edge = max(edge, step(0.25, n - d) * step(0.5, c.a));
      }
      col = mix(col, col * 0.45, edge);

      col += bayer(gl_FragCoord.xy) * 0.06;
      vec3 best = palette[0];
      float bestD = 1e9;
      for (int k = 0; k < ${PALETTE.length}; k++) {
        vec3 e = col - palette[k];
        float dist = dot(e, e);
        if (dist < bestD) { bestD = dist; best = palette[k]; }
      }
      gl_FragColor = vec4(best, 1.0);
    }`,
};

// Palette entries go to the shader as the sRGB values they are written as.
function srgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return new T.Vector3((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

// The Pi Web icon: a speech bubble with its tail at the lower left and a π.
function piBubble() {
  const group = new T.Group();
  const a = (deg) => (deg * Math.PI) / 180;
  const bubble = new T.Shape();
  bubble.moveTo(Math.cos(a(252)), Math.sin(a(252)));
  bubble.absarc(0, 0, 1, a(252), a(198) + Math.PI * 2, false);
  bubble.lineTo(-1.08, -1.12);
  bubble.closePath();
  const depth = 0.42;
  const body = new T.Mesh(
    new T.ExtrudeGeometry(bubble, { depth, bevelEnabled: true, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 2, curveSegments: 40 }),
    new T.MeshLambertMaterial({ color: "#24464f" }),
  );
  body.castShadow = true;
  group.add(body);

  const pi = [];
  const bar = new T.Shape();
  bar.moveTo(-0.6, 0.24);
  bar.quadraticCurveTo(-0.62, 0.46, -0.4, 0.46);
  bar.lineTo(0.62, 0.46);
  bar.lineTo(0.62, 0.25);
  bar.lineTo(-0.38, 0.25);
  bar.quadraticCurveTo(-0.46, 0.25, -0.46, 0.18);
  bar.closePath();
  pi.push(bar);
  const left = new T.Shape();
  left.moveTo(-0.32, 0.27);
  left.lineTo(-0.12, 0.27);
  left.quadraticCurveTo(-0.16, -0.25, -0.36, -0.58);
  left.lineTo(-0.58, -0.58);
  left.quadraticCurveTo(-0.34, -0.25, -0.32, 0.27);
  pi.push(left);
  const right = new T.Shape();
  right.moveTo(0.14, 0.27);
  right.lineTo(0.34, 0.27);
  right.lineTo(0.34, -0.34);
  right.quadraticCurveTo(0.34, -0.42, 0.44, -0.42);
  right.lineTo(0.5, -0.42);
  right.lineTo(0.5, -0.58);
  right.lineTo(0.32, -0.58);
  right.quadraticCurveTo(0.14, -0.58, 0.14, -0.4);
  right.closePath();
  pi.push(right);
  const glyph = new T.Mesh(
    new T.ExtrudeGeometry(pi, { depth: 0.16, bevelEnabled: false, curveSegments: 10 }),
    new T.MeshLambertMaterial({ color: "#ffffff" }),
  );
  glyph.position.z = depth + 0.06;
  glyph.castShadow = true;
  group.add(glyph);

  // Turn about the middle of the bubble.
  group.children.forEach((child) => { child.position.z -= depth / 2; });
  return group;
}

const lambert = (color) => new T.MeshLambertMaterial({ color });

// Pointer shapes on a pixel grid, y down, tip at the origin.
const ARROW = [[0, 0], [0, 13], [3, 10], [5, 15], [7, 14], [5, 9], [9, 9]];
const HAND = [[5, 0], [7, 0], [7, 6], [12, 6], [12, 13], [10, 15], [5, 15], [1, 10], [1, 8], [2, 8], [5, 10]];

function pointerMesh(points, tipX) {
  const s = 0.066;
  const shape = new T.Shape(points.map(([x, y]) => new T.Vector2((x - tipX) * s, -y * s)));
  const mesh = new T.Mesh(new T.ExtrudeGeometry(shape, { depth: 0.09, bevelEnabled: false }), lambert("#ffffff"));
  mesh.castShadow = true;
  return mesh;
}

export function mount(container, { reducedMotion = false } = {}) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100%;height:100%;image-rendering:pixelated;image-rendering:crisp-edges";
  container.append(canvas);

  const renderer = new T.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: "low-power" });
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.setClearColor(0x000000, 0);

  const scene = new T.Scene();
  scene.add(new T.HemisphereLight("#ffffff", "#9aa0a4", 2.0));
  const sun = new T.DirectionalLight("#ffffff", 2.8);
  sun.position.set(-4, 9, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(512, 512);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 30 });
  scene.add(sun);

  const ground = new T.Mesh(new T.PlaneGeometry(40, 40), new T.ShadowMaterial({ color: "#5b6166", opacity: 0.22 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -2.6;
  ground.receiveShadow = true;
  scene.add(ground);

  const logo = piBubble();
  logo.scale.setScalar(1.3);
  scene.add(logo);

  // The big pointer: an arrow and a hand, one shown at a time.
  const cursor = new T.Group();
  const arrow = pointerMesh(ARROW, 0);
  const hand = pointerMesh(HAND, 6);
  hand.visible = false;
  cursor.add(arrow, hand);
  cursor.position.set(1.6, -1.0, 1.5);
  scene.add(cursor);

  // A few rings and trail pixels, reused.
  const rings = Array.from({ length: 4 }, () => {
    const mesh = new T.Mesh(new T.RingGeometry(0.8, 1, 24), new T.MeshBasicMaterial({ color: "#245bce", transparent: true, opacity: 0, depthWrite: false }));
    mesh.visible = false;
    mesh.userData.age = 1;
    scene.add(mesh);
    return mesh;
  });
  const trailColours = ["#245bce", "#5a8792", "#3c9a63", "#a4a9ad"];
  const trail = Array.from({ length: 18 }, (_, i) => {
    const mesh = new T.Mesh(new T.BoxGeometry(0.09, 0.09, 0.09), lambert(trailColours[i % trailColours.length]));
    mesh.visible = false;
    mesh.userData.age = 1;
    scene.add(mesh);
    return mesh;
  });
  let nextTrail = 0;

  const camera = new T.PerspectiveCamera(24, 1, 4, 40);
  camera.position.set(0, 1.4, 10.5);
  camera.lookAt(0, -0.1, 0);

  const color = new T.WebGLRenderTarget(1, 1, { minFilter: T.NearestFilter, magFilter: T.NearestFilter, depthTexture: new T.DepthTexture(1, 1) });
  const postMaterial = new T.ShaderMaterial({
    ...post,
    uniforms: {
      tColor: { value: color.texture },
      tDepth: { value: color.depthTexture },
      size: { value: new T.Vector2(1, 1) },
      bg: { value: srgb(BG) },
      palette: { value: PALETTE.map(srgb) },
      near: { value: camera.near },
      far: { value: camera.far },
    },
    depthTest: false,
    depthWrite: false,
  });
  const postScene = new T.Scene();
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), postMaterial);
  quad.frustumCulled = false;
  postScene.add(quad);
  const postCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // Half the visible width and height on the plane the pointer moves in.
  const reach = new T.Vector2(3, 2);
  function resize() {
    const rect = container.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const height = Math.max(100, Math.round(Math.min(PIXEL_ROWS, rect.height / 2)));
    const width = Math.round((height * rect.width) / rect.height);
    renderer.setSize(width, height, false);
    color.setSize(width, height);
    postMaterial.uniforms.size.value.set(width, height);
    camera.aspect = width / height;
    camera.zoom = Math.min(1, camera.aspect / 1.45);
    camera.updateProjectionMatrix();
    const distance = camera.position.z - cursor.position.z;
    const half = Math.tan((camera.fov * Math.PI) / 360) * distance / camera.zoom;
    reach.set(half * camera.aspect * 0.82, half * 0.72);
    draw(performance.now());
  }

  // Where the big pointer is headed. The real pointer anywhere in the window
  // maps onto the scene, as if the scene were a small copy of the page.
  const goal = new T.Vector2(1.6, -1.0);
  const velocity = new T.Vector2();
  let lastInput = -Infinity;
  let overLink = false;
  let press = 0; // 1 just pressed, easing back to 0
  let spin = 0; // the icon's spin after a tap, in radians left to turn
  let hop = 0;

  function onMove(event) {
    if (event.pointerType === "touch") return;
    lastInput = performance.now();
    goal.set(((event.clientX / innerWidth) * 2 - 1) * reach.x, -((event.clientY / innerHeight) * 2 - 1) * reach.y + 0.2);
    overLink = !!event.target.closest?.("a, button, [role=button]");
  }
  function tap() {
    press = 1;
    const ring = rings.find((r) => r.userData.age >= 1) ?? rings[0];
    ring.userData.age = 0;
    ring.position.set(cursor.position.x, cursor.position.y, cursor.position.z - 0.05);
    ring.visible = true;
    // A tap on the icon sets it spinning and hopping.
    if (Math.hypot(cursor.position.x - logo.position.x, cursor.position.y - logo.position.y) < 1.5) {
      spin += Math.PI * 2;
      hop = 1;
    }
  }
  function onDown(event) {
    if (event.button !== 0) return;
    if (event.pointerType !== "touch") lastInput = performance.now();
    tap();
  }
  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("pointerdown", onDown, { passive: true });

  // Left alone, the pointer wanders around the icon and taps it now and then.
  let nextWanderTap = 0;
  function wander(t) {
    const k = t / 1000;
    goal.set(Math.sin(k * 0.7) * reach.x * 0.75, Math.sin(k * 1.1 + 1) * reach.y * 0.6 + 0.1);
    if (t > nextWanderTap) {
      if (nextWanderTap) {
        goal.set(logo.position.x + 0.2, logo.position.y + 0.1);
        if (cursor.position.distanceTo(new T.Vector3(goal.x, goal.y, cursor.position.z)) < 0.4) {
          tap();
          nextWanderTap = t + 4200;
        }
      } else {
        nextWanderTap = t + 2500;
      }
    }
  }

  let lastT = performance.now();
  const gaze = new T.Vector2(0.35, -0.15);
  function draw(t) {
    const dt = Math.min(0.05, (t - lastT) / 1000);
    lastT = t;
    const idle = t - lastInput > 4000;
    if (idle && !reducedMotion) wander(t);
    if (idle) overLink = false;

    // A spring toward the goal: quick, with a little overshoot.
    const ax = (goal.x - cursor.position.x) * 90 - velocity.x * 14;
    const ay = (goal.y - cursor.position.y) * 90 - velocity.y * 14;
    velocity.x += ax * dt;
    velocity.y += ay * dt;
    cursor.position.x += velocity.x * dt;
    cursor.position.y += velocity.y * dt;
    // Lean into the motion, press in when clicked.
    cursor.rotation.z = T.MathUtils.clamp(-velocity.x * 0.05, -0.5, 0.5);
    cursor.rotation.x = T.MathUtils.clamp(velocity.y * 0.04, -0.4, 0.4);
    cursor.rotation.y = -0.35;
    press = Math.max(0, press - dt * 4);
    cursor.scale.setScalar(1 - press * 0.25);
    cursor.position.z = 1.5 - press * 0.5;
    arrow.visible = !overLink;
    hand.visible = overLink;

    // Pixels fall off the pointer while it moves fast.
    const speed = velocity.length();
    if (speed > 3 && !reducedMotion) {
      const p = trail[nextTrail];
      nextTrail = (nextTrail + 1) % trail.length;
      p.userData.age = 0;
      p.position.set(cursor.position.x + (Math.random() - 0.5) * 0.1, cursor.position.y + (Math.random() - 0.5) * 0.1, cursor.position.z - 0.1);
      p.rotation.set(Math.random() * 3, Math.random() * 3, 0);
      p.visible = true;
    }
    for (const p of trail) {
      if (!p.visible) continue;
      p.userData.age += dt * 1.8;
      p.position.y -= dt * 0.4;
      p.scale.setScalar(Math.max(0.01, 1 - p.userData.age));
      if (p.userData.age >= 1) p.visible = false;
    }
    for (const ring of rings) {
      if (!ring.visible) continue;
      ring.userData.age += dt * 1.6;
      const a = ring.userData.age;
      ring.scale.setScalar(0.15 + a * 0.75);
      ring.material.opacity = Math.max(0, 0.9 * (1 - a));
      if (a >= 1) ring.visible = false;
    }

    // The icon watches the pointer, spins off a tap and hops.
    gaze.lerp(new T.Vector2(cursor.position.x / reach.x, cursor.position.y / reach.y), reducedMotion ? 1 : 0.1);
    spin = Math.max(0, spin - dt * Math.max(2, spin * 3));
    hop = Math.max(0, hop - dt * 2.2);
    logo.rotation.y = gaze.x * 0.8 + spin;
    logo.rotation.x = -gaze.y * 0.45;
    logo.position.y = (reducedMotion ? 0 : Math.sin(t / 1100) * 0.08) + Math.sin(hop * Math.PI) * 0.45;

    renderer.setRenderTarget(color);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(postScene, postCamera);
  }

  // 60 frames a second while things move, 30 when calm, none while the scene
  // is off screen or the tab is hidden.
  let visible = true;
  let frame = 0;
  let last = 0;
  function loop(t) {
    frame = requestAnimationFrame(loop);
    const busy = t - lastInput < 1500 || press > 0 || spin > 0;
    if (!visible || document.hidden || t - last < (busy ? 15 : 33)) return;
    last = t;
    draw(t);
  }
  const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; });
  seen.observe(container);
  const sized = new ResizeObserver(resize);
  sized.observe(container);
  resize();
  if (!reducedMotion) frame = requestAnimationFrame(loop);

  return () => {
    cancelAnimationFrame(frame);
    seen.disconnect();
    sized.disconnect();
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerdown", onDown);
    renderer.dispose();
    canvas.remove();
  };
}
