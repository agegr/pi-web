// From pi-roam-computer-use (MIT, Copyright (c) 2026 Mario Zechner).
// How the picture is magnified in its pane, as numbers: what fingers make of it while they are down, with a little give at
// the edges, and what it comes to rest at.

/** A place on the page. */
export type Point = { readonly x: number; readonly y: number };

/** Its scale, and its shift from the pane's middle in the page's pixels. */
export type Zoom = { readonly scale: number; readonly x: number; readonly y: number };

export type Size = { readonly width: number; readonly height: number };

/**
 * The pane, and the picture as large as it is there unzoomed. `below`: how much of the pane may stay empty below it, where
 * what is at its foot has to be seen over a keyboard.
 */
export type Room = { readonly pane: Size; readonly picture: Size; readonly below?: number };

export const UNZOOMED: Zoom = { scale: 1, x: 0, y: 0 };

const ZOOM_MAX = 8;

/** A picture this little magnified is not meant to be. */
const HARDLY = 1.03;

/** `value` kept between `least` and `most`; what is beyond counts less and less, up to `give`. */
function held(value: number, least: number, most: number, give: number): number {
  const inside = Math.min(Math.max(value, least), most);
  const beyond = value - inside;
  return give === 0 ? inside : inside + (Math.sign(beyond) * give * Math.abs(beyond)) / (Math.abs(beyond) + 2 * give);
}

/**
 * How far a picture `length` long may be from the middle of its `room`: it covers it where it is longer, and is all inside
 * where not.
 */
const most = (length: number, room: number): number => Math.abs(length - room) / 2;

/** How much higher than the middle an unzoomed picture stands: upright on a phone two thirds of the empty room are below. */
const raised = ({ pane, picture }: Room): number =>
  pane.height > pane.width ? Math.max(0, pane.height - picture.height) / 6 : 0;

/** `zoom` that fills the pane's height, `spot` of the picture in sight. */
export function filling(spot: Point, room: Room): Zoom {
  const { pane, picture } = room;
  const scale = Math.min(Math.max(pane.height / Math.max(1, picture.height), 1), ZOOM_MAX);
  return resting({ scale, x: (0.5 - spot.x) * picture.width * scale, y: 0 }, room);
}

/** `zoom` as it may stay: over the pane or inside it, and at its place once it is no larger than the pane. */
export function resting(zoom: Zoom, { pane, picture, below = 0 }: Room): Zoom {
  if (zoom.scale < HARDLY && below === 0) return { ...UNZOOMED, y: -raised({ pane, picture }) };
  const scale = Math.min(zoom.scale, ZOOM_MAX);
  // Smaller again around the pane's middle, where it was too large.
  const less = scale / zoom.scale;
  const x = most(picture.width * scale, pane.width);
  const y = most(picture.height * scale, pane.height);
  return { scale, x: held(zoom.x * less, -x, x, 0), y: held(zoom.y * less, -y - below, y, 0) };
}

/** `start` with what was at `from` (from the pane's middle) at `to`, and `scale` times as large; gives a little at its limits. */
export function pinched(start: Zoom, from: Point, to: Point, scale: number, { pane, picture }: Room): Zoom {
  const next = held(start.scale * scale, 1, ZOOM_MAX, start.scale * scale < 1 ? 0.25 : 1);
  const grown = next / start.scale;
  const along = (shift: number, a: number, b: number, length: number, room: number) => {
    // Magnified, it goes with the fingers farther than it may stay: on the way it is as long as the pane once, and that
    // has one place only.
    const limit = most(length * next, room) + (room / 2) * Math.min(1, Math.abs(Math.log(grown)));
    return held(b - (a - shift) * grown, -limit, limit, room / 6);
  };
  return {
    scale: next,
    x: along(start.x, from.x, to.x, picture.width, pane.width),
    y: along(start.y, from.y, to.y, picture.height, pane.height),
  };
}

/** How near the edge of the pane the pointer comes before a zoomed picture moves along, as a part of the pane. */
const EDGE = 0.15;

/** Where `spot` (0 to 1 of the picture) is along an axis, from the pane's middle. */
const placed = (spot: number, length: number, scale: number, shift: number) => (spot - 0.5) * length * scale + shift;

/** `zoom` moved just so far that `spot` of the picture is not at the edge of the pane: the picture follows the pointer. */
export function followed(zoom: Zoom, spot: Point, room: Room): Zoom {
  const along = (shift: number, at: number, length: number, pane: number) => {
    // All of it is in the pane: nothing to follow.
    if (length * zoom.scale <= pane) return shift;
    const from = placed(at, length, zoom.scale, shift);
    const far = pane * (0.5 - EDGE);
    return shift + held(from, -far, far, 0) - from;
  };
  const { pane, picture } = room;
  const x = along(zoom.x, spot.x, picture.width, pane.width);
  const y = along(zoom.y, spot.y, picture.height, pane.height);
  return resting({ scale: zoom.scale, x, y }, room);
}

/** How far down what is typed may be over a keyboard, as a part of what is left of the pane. */
const TYPED = 2 / 3;

/** `zoom` with `spot`, where something is typed, no lower than it is seen well in a pane that a keyboard made low. */
export function lifted(zoom: Zoom, spot: Point, room: Room): Zoom {
  const { pane, picture } = room;
  const lowest = pane.height * (TYPED - 0.5);
  const at = placed(spot.y, picture.height, zoom.scale, zoom.y);
  const isSeen = at <= lowest && at > pane.height * (EDGE - 0.5);
  const y = isSeen ? zoom.y : zoom.y + lowest - at;
  return followed({ ...zoom, y }, { x: spot.x, y: spot.y }, room);
}

/** `spot` of the picture, or the nearest one that `zoom` shows and `followed` leaves alone. */
export function inSight(zoom: Zoom, spot: Point, { pane, picture }: Room): Point {
  const along = (shift: number, at: number, length: number, room: number) => {
    const far = room * (0.5 - EDGE);
    const from = placed(at, length, zoom.scale, shift);
    // At an edge of the picture that is in sight nothing is left to follow.
    const [first, last] = [placed(0, length, zoom.scale, shift), placed(1, length, zoom.scale, shift)];
    const least = first >= -room / 2 - 1 ? first : -far;
    const most = last <= room / 2 + 1 ? last : far;
    return (held(from, least, most, 0) - shift) / (length * zoom.scale) + 0.5;
  };
  return {
    x: along(zoom.x, spot.x, picture.width, pane.width),
    y: along(zoom.y, spot.y, picture.height, pane.height),
  };
}
