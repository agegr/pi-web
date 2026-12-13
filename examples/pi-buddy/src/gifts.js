import * as T from "three";
import { bloom } from "./companion.js";
import { bitmap, cable, flat, group, mesh, pixels } from "./shapes.js";

function daisy(world, color) {
  const plant = group(world);
  const leaf = new T.SphereGeometry(1, 9, 6);
  cable(plant, 0x618139, 0.018, [
    [0, -0.333, 0],
    [0, 0, 0],
    [-0.035, 0.22, 0],
    [0, 0.417, 0],
  ]);
  for (const s of [-1, 1]) {
    const frond = mesh(plant, leaf, 0x94aa42, 0.069 * s - 0.021, 0.124 + s * 0.04, 0);
    frond.scale.set(0.126, 0.041, 0.049);
    frond.rotation.z = s * 0.59;
  }
  const head = group(plant, 0, 0.417, 0);
  head.rotation.x = -0.56;
  const ivory = new T.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.64 });
  for (let i = 0; i < 9; i++) {
    const a = (i * 2 * Math.PI) / 9;
    const petal = mesh(head, leaf, ivory, 0.112 * Math.cos(a), 0.112 * Math.sin(a), 0);
    petal.rotation.z = a;
    petal.scale.set(0.096, 0.052, 0.031);
  }
  mesh(head, leaf, flat(0xffad24), 0, 0, 0.022).scale.set(0.086, 0.086, 0.062);
  return { plant, head };
}

function token(world, color, shape) {
  const size = shape[0].length + 2;
  const map = bitmap(size, size, (c) => {
    pixels(c, "#472713", shape, 1, 2);
    pixels(c, color, shape, 1, 1);
  });
  const icon = new T.Sprite(new T.SpriteMaterial({ map, depthWrite: false }));
  world.add(icon);
  return icon;
}

// The same stem travels from the verge to the claw and into the enamel cup.
export function gifts(world, robot) {
  const stem = new T.Vector3(bloom.x, 0.357, bloom.z);
  const cup = new T.Vector3();
  const cupCenter = new T.Vector3();
  const flowers = [0xfff4c5, 0xff9571, 0xffcf44].map((color) => daisy(world, color));
  const heart = token(world, "#ff7861", [
    ".##...##.",
    "####.####",
    "#########",
    "#########",
    ".#######.",
    "..#####..",
    "...###...",
    "....#....",
  ]);
  const spark = token(world, "#ffe192", ["...#...", "...#...", "..###..", "#######", "..###..", "...#...", "...#..."]);
  const center = new T.Vector3();
  const ink = flat(0xffe199);
  const mark = mesh(world, new T.RingGeometry(0.134, 0.162, 24), ink);
  mark.rotation.x = -Math.PI / 2;
  ink.transparent = true;
  ink.opacity = 0;
  ink.depthWrite = false;
  return {
    stem,
    cup,
    overSpark(ray) {
      return spark.visible && ray.distanceToPoint(spark.position) < 0.224;
    },
    mark(point) {
      mark.position.set(point.x, 0.041, point.z);
      ink.opacity = 1;
    },
    hit(ray, play, radius) {
      if (play.flowers >= flowers.length || (play.inHand && play.kind !== "offer")) return false;
      return (
        ray.distanceSqToPoint(center) < radius * radius ||
        (!play.inHand && ray.distanceSqToPoint(cupCenter) < radius * radius)
      );
    },
    animate(t, dt, play) {
      const { flowers: count, inHand, joy, rub, slap, offer, kind, age } = play;
      cupCenter.copy(cup);
      cupCenter.y -= 0.27;
      for (const [i, { plant, head }] of flowers.entries()) {
        plant.visible = i <= count;
        if (!plant.visible) continue;
        const held = i === count && inHand;
        const planted = i < count;
        const spread = [0, 1, -1][i];
        plant.position.copy(planted ? cup : stem);
        if (held) robot.hands[1].localToWorld(plant.position.set(0, -0.142, 0));
        plant.rotation.set(0, 0.81, planted ? spread * 0.445 : 0.077 * Math.sin(t * 2.62) - 0.141 * offer);
        if (planted) {
          plant.position.x -= spread * 0.055;
          plant.position.z += spread * 0.057;
        }
        plant.scale.setScalar((planted ? 0.885 : 1) + (held ? 0.185 * offer : 0));
        if (i === count) head.getWorldPosition(center);
      }
      const love = Math.max(joy, rub * 0.96);
      heart.visible = love > 0.1;
      if (heart.visible) {
        robot.target.getWorldPosition(heart.position);
        heart.position.y += 1.014 + 0.131 * Math.sin(age * 3.24);
        heart.position.x += 0.349;
        heart.scale.setScalar(love * 0.422);
      }
      const inviting = kind === "invite" || kind === "offer";
      spark.visible = inviting || slap > 0.1;
      if (spark.visible) {
        if (kind === "invite") {
          robot.target.getWorldPosition(spark.position);
          spark.position.y += 1.014 + 0.066 * Math.sin(age * 3.24);
          spark.position.x += 0.349;
        } else {
          if (kind === "offer") spark.position.copy(center);
          else robot.hands[play.side === 1 ? 1 : 0].localToWorld(spark.position.set(0, -0.165, 0));
          spark.position.y += 0.328 - 0.212 * slap;
        }
        spark.scale.setScalar(0.23 + 0.094 * Math.sin(t * 6.2) + 0.29 * slap);
      }
      ink.opacity = Math.max(0, ink.opacity - dt * 0.88);
      mark.visible = ink.opacity > 0;
      mark.scale.setScalar(2 - ink.opacity);
    },
  };
}
