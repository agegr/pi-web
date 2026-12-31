// From pi-roam-computer-use (MIT, Copyright (c) 2026 Mario Zechner).
// Two fingers on the picture: they scroll the computer, or move and magnify the picture under them. What it is shows by
// what goes farther in the first moments, the middle between them or their distance: hands that pinch drift, and one finger
// does most of it. The picture is worked out from where the fingers were when it began, never from the step before, so what
// was between them stays there.

import type { Point } from "./zoom";

/** What two fingers ask for. */
export type TwoAct =
  /** Scrolls the computer by so many of the page's pixels. */
  | { readonly do: "scroll"; readonly at: Point; readonly dx: number; readonly dy: number }
  /** The picture as it was when this began: what was at `from` is at `to`, `scale` times as large. */
  | {
      readonly do: "zoom";
      readonly begins: boolean;
      readonly from: Point;
      readonly to: Point;
      readonly scale: number;
    };

/** Two fingers: the middle between them, and how far apart they are. */
type Pair = { readonly middle: Point; readonly distance: number };

/** How far fingers go, middle and distance together, before it is said what they do. */
const DECIDED = 16;

/** Until they went this far, fingers that scroll may turn out to pinch: apart by this much, and more than they moved. */
const EARLY = 90;
const CLEARLY = 24;

export function apart(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pair([a, b]: readonly [Point, Point]): Pair {
  // Fingers nearer than this are as good as one: a pixel more between them is no zoom.
  return { middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(24, apart(a, b)) };
}

/** Two fingers from where they came down, until one of them leaves. */
export class TwoFingers {
  /** They only ever move the picture: there is nothing to scroll. */
  readonly #freely: boolean;
  readonly #start: Pair;
  /** Where the picture's change is worked out from, and the last place scrolled from. */
  #from: Pair;
  #last: Pair;
  #mode: "scroll" | "zoom" | undefined;

  constructor(fingers: readonly [Point, Point], freely: boolean) {
    this.#start = pair(fingers);
    this.#from = this.#start;
    this.#last = this.#start;
    this.#freely = freely;
  }

  /** Whether they have the picture. */
  get zooms(): boolean {
    return this.#mode === "zoom";
  }

  /** What they ask for at `fingers`: both of them as they are at one moment, or one that moved first looks like a pinch. */
  at(fingers: readonly [Point, Point]): TwoAct | undefined {
    const now = pair(fingers);
    const { middle: last, distance } = this.#last;
    if (last.x === now.middle.x && last.y === now.middle.y && distance === now.distance) return undefined;
    this.#last = now;
    const before = this.#mode;
    this.#mode = this.#modeAt(now);
    if (this.#mode === undefined) return undefined;
    if (this.#mode === "scroll") {
      const { middle } = this.#from;
      this.#from = now;
      // The page follows the fingers: they move up to see what is below.
      return { do: "scroll", at: now.middle, dx: middle.x - now.middle.x, dy: middle.y - now.middle.y };
    }
    const begins = before !== "zoom";
    // From here on, where it had to be found out first: the picture does not jump to make up for it.
    if (begins && !this.#freely) this.#from = now;
    return {
      do: "zoom",
      begins,
      from: this.#from.middle,
      to: now.middle,
      scale: now.distance / this.#from.distance,
    };
  }

  #modeAt({ middle, distance }: Pair): "scroll" | "zoom" | undefined {
    if (this.#freely || this.#mode === "zoom") return "zoom";
    const moved = apart(middle, this.#start.middle);
    const spread = Math.abs(distance - this.#start.distance);
    if (this.#mode === undefined && moved + spread < DECIDED) return undefined;
    // One finger that goes while the other stays spreads twice as far as it moves the middle.
    if (this.#mode === undefined) return spread > moved ? "zoom" : "scroll";
    return moved + spread < EARLY && spread > CLEARLY && spread > moved ? "zoom" : "scroll";
  }
}
