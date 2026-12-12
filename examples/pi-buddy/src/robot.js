import { makeMechanic } from "./mechanic.js";
import { PI, block, flat, group } from "./shapes.js";

export function makeRobot(world) {
  const { body, head, brush, animate } = makeMechanic(world);
  const bits = Array.from({ length: 30 }, (_, i) =>
    block(world, flat([0xff7461, 0x36f7c5, 0xffd554, 0xffa6ff][i % 4]), 0.068, 0.147, 0.051),
  );
  const zzz = Array.from({ length: 3 }, () => {
    const z = group(world);
    const color = flat(0xffedac);
    for (const s of [-1, 1]) block(z, color, 0.25, 0.053, 0.039, 0, 0.101 * s, 0);
    block(z, color, 0.054, 0.279, 0.039).rotation.z = -PI / 4;
    return z;
  });
  return {
    target: head,
    brush,
    pose(t, state) {
      animate(t, state);
      const { cheering, resting } = state;
      bits.forEach((b, i) => {
        b.visible = cheering > 0.043;
        if (!b.visible) return;
        const u = (i * 0.618 + t * 0.623) % 1;
        const angle = 2.4 * i;
        const r = 0.4 + u * 1.695;
        b.position.set(
          body.position.x + Math.sin(angle) * r,
          1.848 + 6.403 * u - 8.11 * u * u,
          body.position.z + Math.cos(angle) * r,
        );
        b.rotation.set(2 * t + i, 3 * t, 4 * t + i);
      });
      zzz.forEach((note, i) => {
        note.visible = resting > 0.46;
        const u = (t * 0.471 + i / 3) % 1;
        note.rotation.y = PI / 4;
        note.scale.setScalar(Math.sin(PI * u) * 1.34);
        note.position.set(body.position.x + 0.621 + u * 0.468, 2.128 + u * 1.108, body.position.z - 0.269);
      });
    },
  };
}
