// From pi-roam-computer-use (MIT, Copyright (c) 2026 Mario Zechner).
// The picture's element as fingers move and magnify it. A finger moves up to 120 times a second: that goes straight to the
// element, at most once for each picture the page draws, and never through React. The computer hears how large the picture is
// once it rests: at each other size its video starts over.

import { filling, followed, inSight, lifted, pinched, type Point, type Room, resting, UNZOOMED, type Zoom } from "./zoom";

/** How long it takes back to where it may stay, and how long it rests before the computer hears its size. */
const BACK_MS = 160;
const RESTED_MS = 250;

/** So much lower a pane gets by nothing but a keyboard, in the page's pixels. */
const KEYBOARD = 110;

/** The picture's element and its pane's; none before React made them. */
type Elements = () => { readonly picture: HTMLElement; readonly pane: HTMLElement } | undefined;

/** One stage's picture. */
export class ZoomedPicture {
  readonly #element: Elements;
  readonly #onRested: () => void;
  #zoom = UNZOOMED;
  /** What it was when the fingers got it; none while they don't have it. */
  #start: Zoom | undefined;
  /** The pane when it last rested. A keyboard is up since then, and how it was before; whether the person moved it since. */
  #calm: Room | undefined;
  #typing: { readonly before: Zoom; readonly room: Room; isMoved: boolean } | undefined;
  #frame: number | undefined;
  #rested: ReturnType<typeof setTimeout> | undefined;

  constructor(element: Elements, onRested: () => void) {
    this.#element = element;
    this.#onRested = onRested;
  }

  get zoom(): Zoom {
    return this.#zoom;
  }

  /** A keyboard is up, and the person did not move the picture since. */
  get isLifted(): boolean {
    return this.#typing !== undefined && !this.#typing.isMoved;
  }

  /** Fingers have it: what was at `from` when they got it (`begins`) is at `to`, both on the page. */
  pinch(begins: boolean, from: Point, to: Point, scale: number): void {
    if (begins || this.#start === undefined) this.#start = this.#zoom;
    clearTimeout(this.#rested);
    if (this.#typing !== undefined) this.#typing.isMoved = true;
    this.#set(pinched(this.#start, this.#fromMiddle(from), this.#fromMiddle(to), scale, this.#room()));
  }

  /** The fingers left it: it goes where it may stay. */
  leave(): void {
    if (this.#start === undefined) return;
    this.#start = undefined;
    this.#set(resting(this.#zoom, this.#room()), true);
    this.changed();
  }

  /** Fills the pane's height with it, `spot` in sight; filled already, all of it shows again. */
  fit(spot: Point): void {
    this.#set(this.isFitted ? resting(UNZOOMED, this.#room()) : filling(spot, this.#room()), true);
    this.changed();
  }

  get isFitted(): boolean {
    const { pane, picture } = this.#room();
    return this.#zoom.scale > 1 && Math.abs(picture.height * this.#zoom.scale - pane.height) < 2;
  }

  /** The picture has its size now: unzoomed it goes to its place at once. */
  placed(): void {
    if (this.#start !== undefined || this.#zoom.scale !== 1 || this.#room().pane.width === 0) return;
    this.#set(resting(this.#zoom, this.#room()));
    this.#draw();
  }

  /** Magnifies it by `scale` around `at`, as a wheel does. */
  wheel(at: Point, scale: number): void {
    const middle = this.#fromMiddle(at);
    const room = this.#room();
    this.#set(resting(pinched(this.#zoom, middle, middle, scale, room), room));
    this.changed();
  }

  /** Moves along so that `spot` is in sight. */
  follow(spot: Point): void {
    if (this.#start === undefined) this.#set(followed(this.#zoom, spot, this.#room()));
  }

  /** `spot`, or the nearest one in sight. */
  inSight(spot: Point): Point {
    return inSight(this.#zoom, spot, this.#room());
  }

  /**
   * The pane is another size. Where a keyboard took a part of it while the person types, what they type at `typed` stays in
   * sight, as large as it was; and all is as before once the keyboard is gone. The computer hears nothing of either.
   */
  resized(typed: Point | undefined): void {
    const [calm, now] = [this.#calm, this.#room()];
    // Behind another tab it has no size, and nobody has to hear of that.
    if (now.pane.width === 0) return;
    if (this.#typing !== undefined && now.pane.height > this.#typing.room.pane.height - KEYBOARD) {
      const { before, isMoved } = this.#typing;
      this.#typing = undefined;
      if (!isMoved) this.#set(before, true);
    } else if (
      typed !== undefined &&
      calm !== undefined &&
      now.pane.width === calm.pane.width &&
      now.pane.height <= calm.pane.height - KEYBOARD
    ) {
      this.#typing ??= { before: this.#zoom, room: calm, isMoved: false };
      const { before, room } = this.#typing;
      const scale = before.scale * (room.picture.width / Math.max(1, now.picture.width));
      if (this.#typing.isMoved) return;
      this.#set(lifted({ ...before, scale }, typed, this.#room()), true);
      return;
    }
    this.changed();
  }

  /** The picture may be another size: the computer hears it, once the fingers left and nothing changes any more. */
  changed(): void {
    clearTimeout(this.#rested);
    this.#rested = setTimeout(() => {
      if (this.#start !== undefined || this.#room().pane.width === 0) return;
      this.#set(resting(this.#zoom, this.#room()));
      if (this.#typing !== undefined) return;
      this.#calm = this.#room();
      this.#onRested();
    }, RESTED_MS);
  }

  close(): void {
    clearTimeout(this.#rested);
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
  }

  #set(zoom: Zoom, back = false): void {
    if (!back && zoom.scale === this.#zoom.scale && zoom.x === this.#zoom.x && zoom.y === this.#zoom.y) return;
    this.#zoom = zoom;
    const picture = this.#element()?.picture;
    if (picture !== undefined) picture.style.transition = back ? `transform ${BACK_MS}ms ease-out` : "";
    this.#frame ??= requestAnimationFrame(() => {
      this.#frame = undefined;
      this.#draw();
    });
  }

  #draw(): void {
    const picture = this.#element()?.picture;
    if (picture === undefined) return;
    const { scale, x, y } = this.#zoom;
    picture.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    // The pointers in it stay as large as they are.
    picture.style.setProperty("--zoom", String(scale));
  }

  #room(): Room {
    const { picture, pane } = this.#element()!;
    return {
      pane: { width: pane.clientWidth, height: pane.clientHeight },
      picture: { width: picture.offsetWidth, height: picture.offsetHeight },
      ...(this.#typing !== undefined && { below: pane.clientHeight / 2 }),
    };
  }

  #fromMiddle({ x, y }: Point): Point {
    const box = this.#element()!.pane.getBoundingClientRect();
    return { x: x - box.left - box.width / 2, y: y - box.top - box.height / 2 };
  }
}
