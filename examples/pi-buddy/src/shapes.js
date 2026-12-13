import * as T from "three";

export const PI = Math.PI;

export function at(parent, child, x = 0, y = 0, z = 0) {
  parent.add(child);
  child.position.set(x, y, z);
  return child;
}

export function group(parent, ...position) {
  return at(parent, new T.Group(), ...position);
}

export function flat(color) {
  return new T.MeshBasicMaterial({ color });
}

export function mesh(parent, geometry, paint, ...position) {
  const material = paint.isMaterial ? paint : new T.MeshLambertMaterial({ color: paint });
  const object = new T.Mesh(geometry, material);
  object.castShadow = object.receiveShadow = !material.isMeshBasicMaterial;
  return at(parent, object, ...position);
}

const cube = new T.BoxGeometry();
export function block(p, color, w, h, d, ...pos) {
  const obj = mesh(p, cube, color, ...pos);
  obj.scale.set(w, h, d);
  return obj;
}

// Batch static blocks separately from screens and moving parts.
export function batch(parent) {
  const blocks = [];
  parent.updateWorldMatrix(true, true);
  parent.traverse((n) => {
    if (!n.isInstancedMesh && n.geometry === cube && n.material.isMeshLambertMaterial && !n.material.map) blocks.push(n);
  });
  if (!blocks.length) return;
  const inverse = parent.matrixWorld.clone().invert();
  const instances = new T.InstancedMesh(cube, new T.MeshLambertMaterial(), blocks.length);
  instances.castShadow = instances.receiveShadow = true;
  blocks.forEach((obj, i) => {
    instances.setMatrixAt(i, obj.matrixWorld.clone().premultiply(inverse));
    instances.setColorAt(i, obj.material.color);
    obj.removeFromParent();
    obj.material.dispose();
  });
  parent.add(instances);
}

export function drum(p, color, radius, h, x, y, z, sides = 10) {
  return mesh(p, new T.CylinderGeometry(radius, radius, h, sides), color, x, y, z);
}

export function cable(p, color, radius, points) {
  const path = new T.CatmullRomCurve3(points.map((pt) => new T.Vector3(...pt)));
  return mesh(p, new T.TubeGeometry(path, points.length * 4, radius, 5), color);
}

export function bitmap(w, h, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext("2d");
  c.imageSmoothingEnabled = false;
  draw(c, w, h);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.magFilter = map.minFilter = T.NearestFilter;
  map.generateMipmaps = false;
  return map;
}

export function picture(p, map, w, h, x, y, z, lit = false) {
  const material = lit ? new T.MeshLambertMaterial({ map }) : new T.MeshBasicMaterial({ map });
  return mesh(p, new T.PlaneGeometry(w, h), material, x, y, z);
}

export function random(seed) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}

export function rect(c, color, x, y, w, h) {
  c.fillStyle = color;
  c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

export function pixels(c, color, data, x, y, s = 1) {
  data.forEach((row, i) => {
    for (let j = 0; j < row.length; j++) if (row[j] !== ".") rect(c, color, x + j * s, y + i * s, s, s);
  });
}

let glow;
export function halo(p, color, size, opacity, ...pos) {
  glow ??= bitmap(96, 96, (c) => {
    const gradient = c.createRadialGradient(48, 48, 0, 48, 48, 48);
    for (const [offset, alpha] of [
      [0, 1],
      [0.2, 0.51],
      [0.5, 0.119],
      [1, 0],
    ]) {
      gradient.addColorStop(offset, "rgba(255,255,255," + alpha + ")");
    }
    c.fillStyle = gradient;
    c.fillRect(0, 0, 96, 96);
  });
  const sprite = new T.Sprite(
    new T.SpriteMaterial({
      map: glow,
      color,
      depthWrite: false,
      blending: T.AdditiveBlending,
      opacity,
    }),
  );
  sprite.scale.setScalar(size);
  return at(p, sprite, ...pos);
}

export function light(p, color, intensity, distance, ...pos) {
  return at(p, new T.PointLight(color, intensity, distance, 1.55), ...pos);
}

// The platform slabs end at y=0.0075. A soft footprint fills the gap
// between a narrow foot and its shadow when the sun is behind foliage.
export function footprint(parent, width, depth, x = 0, z = 0) {
  const map = bitmap(48, 48, (c) => {
    const gradient = c.createRadialGradient(24, 24, 0, 24, 24, 24);
    gradient.addColorStop(0, "#070a06e0");
    gradient.addColorStop(0.5, "#070a0676");
    gradient.addColorStop(1, "#070a0600");
    c.fillStyle = gradient;
    c.fillRect(0, 0, 48, 48);
  });
  map.magFilter = T.LinearFilter;
  const material = new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
  const shadow = mesh(parent, new T.PlaneGeometry(width, depth), material, x, 0.012, z);
  shadow.rotation.x = -PI / 2;
  return shadow;
}
