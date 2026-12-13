import { makeMechanic } from "./mechanic.js";
import * as T from "three";
import { bitmap, pixels } from "./shapes.js";

function marker(body, color, glyph) {
  const map = bitmap(9, 11, (c) => {
    pixels(c, "#211f17", glyph, 1, 2);
    pixels(c, color, glyph, 1, 1);
  });
  const icon = new T.Sprite(new T.SpriteMaterial({ map, depthWrite: false }));
  body.add(icon);
  return (t, amount) => {
    icon.visible = amount > 0.08;
    icon.position.set(0.565, 2.42 + 0.045 * Math.sin(t * 3), 0.15);
    icon.scale.set(0.44 * amount, 0.54 * amount, 1);
  };
}

export function makeRobot(world, field) {
  const { body, head, animate, hands } = makeMechanic(world, field);
  const question = marker(body, "#ffe196", [
    ".#####.",
    "##...##",
    ".....##",
    "....##.",
    "...##..",
    "...##..",
    ".......",
    "...##..",
    "...##..",
  ]);
  const alert = marker(body, "#ff9560", [
    "..###..",
    "..###..",
    "..###..",
    "..###..",
    "...##..",
    "...##..",
    ".......",
    "...##..",
    "...##..",
  ]);
  return {
    target: head,
    body,
    hands,
    pose(t, state) {
      animate(t, state);
      question(t, state.waiting);
      alert(t, state.failed);
    },
  };
}
