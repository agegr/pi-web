// The picture and everything the person does on it: mouse and wheel, fingers as on a trackpad, keys
// and text (adapted from screen-stage.tsx of pi-roam-computer-use; MIT, Copyright (c) 2026 Mario
// Zechner). Text comes through a field no one sees, where dead keys, input methods, emoji and a
// phone's keyboard end up as what they write.

import { forWindows, keyRecord, letGo, type MouseButton, moveTo, press, pressKey, scrollBy, shortcut, type Spot } from "./input";
import type { ScreenSession, State } from "./session";
import { HOLD_MS, type PadAct, Trackpad } from "./trackpad";
import type { Point } from "./zoom";
import { ZoomedPicture } from "./zoomed-picture";

const ON_MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

/** How soon and how near a click follows another to count as a double click. */
const DOUBLE_MS = 400;
const DOUBLE_PX = 5;
/** The mouse's buttons, by the browser's bit of each (`PointerEvent.buttons`). */
const BUTTONS: readonly (readonly [bit: number, button: MouseButton])[] = [[1, 0], [2, 1], [4, 2]];
/** In the field at all times, so that a phone's keyboard has something to delete. */
const FILLER = "\u200b";
/** So long after the person moved it their pointer is where they put it, whatever the host says. */
const OWN_MS = 800;
/** How often it is looked again whether a finger that trembled holds still now. */
const LOOK_MS = 50;

const POINTER = `<svg aria-hidden="true" height="24" viewBox="0 0 14 20" width="17"><path d="M1 1v15l4-3.6L7.6 19l2.6-1.1L7.6 11.6H13z"/></svg>`
  + `<svg aria-hidden="true" class="edge" height="24" viewBox="0 0 24 24" width="24"><path d="M2 12l5.5-5v3.2h9V7L22 12l-5.5 5v-3.2h-9V17z"/></svg>`;

export class Stage {
  readonly element = document.createElement("div");
  readonly canvas = document.createElement("canvas");
  readonly field = document.createElement("textarea");
  readonly #picture = document.createElement("div");
  readonly #pointerMark = document.createElement("div");
  readonly #session: () => ScreenSession;
  readonly #zoomed: ZoomedPicture;
  readonly #pad: Trackpad;
  readonly #observer: ResizeObserver;
  /** Keys held on the key row: added to the next key, letter or click, then let go. */
  #modifiers = 0;
  readonly #onModifiers: () => void;
  /** Where the person's pointer is, by the last they did here; drawn while fingers move it. */
  #pointer: Spot = { x: 0.5, y: 0.5 };
  #ownMove = Number.NEGATIVE_INFINITY;
  /** Where they clicked last: what they type goes there. */
  #clicked: Spot | undefined;
  readonly #fingers = new Set<number>();
  #resting: ReturnType<typeof setTimeout> | undefined;
  #drawing: number | undefined;
  /** The mouse's buttons as they were said last, as the browser's bits. */
  #buttons = 0;
  #lastDown = { at: { x: 0, y: 0 }, time: 0, clicks: 0, button: 0 };
  #size: State["size"];
  #caret: Spot | undefined;

  constructor(session: () => ScreenSession, label: string, onModifiers: () => void) {
    this.#session = session;
    this.#onModifiers = onModifiers;
    this.element.className = "stage";
    this.element.setAttribute("role", "application");
    this.element.setAttribute("aria-label", label);
    this.#picture.className = "picture";
    this.#pointerMark.className = "own";
    this.#pointerMark.hidden = true;
    this.#pointerMark.innerHTML = POINTER;
    this.#picture.append(this.canvas, this.#pointerMark);
    Object.assign(this.field, { className: "typed", autocomplete: "off", spellcheck: false, value: FILLER });
    this.field.setAttribute("aria-label", label);
    this.field.setAttribute("autocapitalize", "none");
    this.field.setAttribute("autocorrect", "off");
    this.element.append(this.#picture, this.field);

    this.#zoomed = new ZoomedPicture(
      () => ({ pane: this.element, picture: this.#picture }),
      () => this.#session().resized(),
    );
    this.#pad = new Trackpad((what) => this.#onPad(what));
    this.#observer = new ResizeObserver(() => this.#fits());
    this.#observer.observe(this.element);
    this.#listen();
  }

  /** What the picture is worth in the device's pixels: at least the pane's own size, before there is one. */
  shown(): { width: number; height: number } {
    const [pane, own] = [this.element.getBoundingClientRect(), this.canvas.getBoundingClientRect()];
    const pixels = (length: number) => Math.min(Math.round(length * devicePixelRatio), 65_535);
    return { width: pixels(Math.max(pane.width, own.width)), height: pixels(Math.max(pane.height, own.height)) };
  }

  get modifiers(): number {
    return this.#modifiers;
  }

  setModifiers(modifiers: number): void {
    this.#modifiers = modifiers;
    this.#onModifiers();
  }

  /** The state is another: the picture's size, who controls it, where the text cursor is. */
  update({ size, controls, taking, caret, holds }: State): void {
    this.element.dataset.controls = String(controls || taking);
    this.#pointerMark.dataset.holds = String(holds);
    if (size?.width !== this.#size?.width || size?.height !== this.#size?.height) {
      this.#size = size;
      // As large as fits the stage both ways: a maximum of its height alone would squash it.
      this.#picture.style.width = size ? `min(100cqw, ${(100 * size.width) / size.height}cqh)` : "100%";
      this.#picture.style.height = size ? `min(100cqh, ${(100 * size.height) / size.width}cqw)` : "100%";
      // An emptied canvas is black, behind a note in the page's own colours.
      this.#picture.style.visibility = size ? "" : "hidden";
      if (size) this.#zoomed.placed();
    }
    if (!size) this.#pointerMark.hidden = true;
    const moved = caret?.x !== this.#caret?.x || caret?.y !== this.#caret?.y;
    this.#caret = caret;
    // It went out of sight under the keyboard: so does the picture's place change.
    if (moved && this.#zoomed.isLifted) this.#fits();
  }

  /** Fills the height with the picture, or shows all of it again. */
  fit(): void {
    this.#zoomed.fit(this.#clicked ?? this.#pointer);
  }

  /** The host's own pointer is at `at` now, and looks like `shape`. */
  moved(at: Spot, shape: string): void {
    this.#pointerMark.dataset.shape = shape;
    // What it says of the person's own moves comes late: only another's count.
    if (this.#fingers.size > 0 || performance.now() - this.#ownMove < OWN_MS) return;
    this.#pointer = at;
    if (!this.#pointerMark.hidden) this.#drawPointer();
  }

  /** Presses the left button where the pointer is, or lets it go. */
  hold(isDown: boolean): void {
    if (isDown) this.#session().use();
    this.#session().input(press(0, isDown, 1, this.#pointer));
  }

  /** A key of the key row, with the modifiers held there. */
  key(usage: number): void {
    this.#session().use();
    this.#session().input(pressKey(usage, true, this.#modifiers));
    this.#session().input(pressKey(usage, false, this.#modifiers));
    this.setModifiers(0);
  }

  close(): void {
    this.#observer.disconnect();
    this.#zoomed.close();
    clearTimeout(this.#resting);
    if (this.#drawing !== undefined) cancelAnimationFrame(this.#drawing);
  }

  #input(record: Uint8Array): void {
    this.#session().input(record);
  }

  #fits(): void {
    const isTyping = document.activeElement === this.field;
    this.#zoomed.resized(isTyping ? (this.#caret ?? this.#clicked ?? this.#pointer) : undefined);
  }

  #spot({ x, y }: Point): Spot {
    const box = this.canvas.getBoundingClientRect();
    return { x: (x - box.left) / Math.max(1, box.width), y: (y - box.top) / Math.max(1, box.height) };
  }

  /** How far the picture scrolls for a pixel of the page: it follows the finger. */
  #pixels(): number {
    return this.#size ? this.#size.width / 2 / Math.max(1, this.canvas.getBoundingClientRect().width) : 1;
  }

  #drawPointer(): void {
    this.#pointerMark.hidden = false;
    this.#pointerMark.style.left = `${this.#pointer.x * 100}%`;
    this.#pointerMark.style.top = `${this.#pointer.y * 100}%`;
  }

  #pointTo(at: Spot): void {
    this.#pointer = at;
    this.#ownMove = performance.now();
    this.#drawPointer();
    this.#input(moveTo(at));
  }

  /** Runs `act` with the keys held on the key row down. */
  #withModifiers(act: () => void): void {
    const usages = [0xe1, 0xe0, 0xe2, 0xe3].filter((_, bit) => (this.#modifiers & (1 << bit)) !== 0);
    for (const usage of usages) this.#input(pressKey(usage, true, 0));
    act();
    for (const usage of usages) this.#input(pressKey(usage, false, 0));
    if (this.#modifiers !== 0) this.setModifiers(0);
  }

  /** What fingers ask for. */
  #onPad(what: PadAct): void {
    if (what.do !== "zoom" && what.do !== "leave") this.#session().use();
    switch (what.do) {
      case "by": {
        const box = this.canvas.getBoundingClientRect();
        const along = (from: number, by: number, length: number) => Math.min(Math.max(from + by / Math.max(1, length), 0), 1);
        this.#pointTo({ x: along(this.#pointer.x, what.dx, box.width), y: along(this.#pointer.y, what.dy, box.height) });
        return this.#zoomed.follow(this.#pointer);
      }
      case "click":
        this.#clicked = this.#pointer;
        return this.#withModifiers(() => {
          this.#input(press(what.button, true, what.clicks, this.#pointer));
          this.#input(press(what.button, false, what.clicks, this.#pointer));
        });
      case "hold":
      case "release":
        // The button for it holds it already.
        if (what.do === "hold" && this.#session().state.holds) return;
        // Nothing else tells a finger that something is held under it.
        if (what.do === "hold") navigator.vibrate?.(15);
        return this.#input(press(0, what.do === "hold", 1, this.#pointer));
      case "scroll":
        return this.#input(scrollBy(what.dx * this.#pixels(), what.dy * this.#pixels(), this.#pointer));
      case "zoom":
        return this.#zoomed.pinch(what.begins, what.from, what.to, what.scale);
      case "leave": {
        this.#zoomed.leave();
        // The picture went on without the pointer: it comes along, or the next move would jump back to it.
        const at = this.#zoomed.inSight(this.#pointer);
        if (at.x !== this.#pointer.x || at.y !== this.#pointer.y) this.#pointTo(at);
      }
    }
  }

  #listen(): void {
    const stage = this.element;
    stage.addEventListener("contextmenu", (event) => event.preventDefault());
    stage.addEventListener("pointerdown", (event) => this.#down(event));
    stage.addEventListener("pointermove", (event) => this.#move(event));
    stage.addEventListener("pointerup", (event) => this.#up(event));
    stage.addEventListener("pointercancel", () => {
      clearTimeout(this.#resting);
      this.#pad.cancel();
      this.#fingers.clear();
      this.#buttons = 0;
      this.#input(letGo());
    });
    stage.addEventListener("wheel", (event) => this.#wheel(event), { passive: false });

    const { field } = this;
    field.addEventListener("keydown", (event) => this.#key(event, true));
    field.addEventListener("keyup", (event) => this.#key(event, false));
    field.addEventListener("input", (event) => this.#typed(event as InputEvent));
    field.addEventListener("compositionend", (event) => {
      this.#session().type(event.data);
      field.value = FILLER;
    });
    field.addEventListener("paste", (event) => {
      event.preventDefault();
      this.#session().type(event.clipboardData?.getData("text/plain") ?? "");
    });
    field.addEventListener("blur", () => {
      // A second mouse button takes the focus from the field: it comes back, and nothing is let go for that.
      if (this.#buttons !== 0 && document.hasFocus()) setTimeout(() => field.focus({ preventScroll: true }));
      // Off the screen a held key would never come up.
      else this.#input(letGo());
    });
  }

  #down(event: PointerEvent): void {
    const at = { x: event.clientX, y: event.clientY };
    this.element.setPointerCapture(event.pointerId);
    if (event.pointerType === "touch") {
      clearTimeout(this.#resting);
      // The first finger on the picture. One that is there still was lost somewhere: with it no two would ever be two.
      if (event.isPrimary || this.#fingers.size === 0) {
        this.#pad.cancel();
        this.#fingers.clear();
      }
      this.#fingers.add(event.pointerId);
      this.#pad.down(event.pointerId, at, event.timeStamp);
      const look = () => {
        if (this.#pad.rested(performance.now())) this.#resting = setTimeout(look, LOOK_MS);
      };
      this.#resting = setTimeout(look, HOLD_MS);
      return;
    }
    event.preventDefault();
    this.#pointerMark.hidden = true;
    this.field.focus({ preventScroll: true });
    this.#session().use();
    const last = this.#lastDown;
    const again = event.timeStamp - last.time < DOUBLE_MS && event.button === last.button
      && Math.hypot(at.x - last.at.x, at.y - last.at.y) < DOUBLE_PX;
    this.#lastDown = { at, time: event.timeStamp, clicks: again ? Math.min(last.clicks + 1, 3) : 1, button: event.button };
    this.#pressed(event);
  }

  /**
   * Presses and lets go what `event` says of the mouse's buttons. A second button down or up while another is held
   * comes as a move, so only all of them together are true.
   */
  #pressed({ buttons, clientX, clientY }: PointerEvent): void {
    const at = this.#spot({ x: clientX, y: clientY });
    for (const [bit, button] of BUTTONS) {
      const isDown = (buttons & bit) !== 0;
      if (isDown !== ((this.#buttons & bit) !== 0)) this.#input(press(button, isDown, this.#lastDown.clicks, at));
    }
    if (buttons !== 0) this.#clicked = at;
    this.#buttons = buttons;
  }

  #move(event: PointerEvent): void {
    const at = { x: event.clientX, y: event.clientY };
    if (event.pointerType === "touch") {
      // Two fingers move in an event each: what they do is worked out once both are heard, as the page draws.
      this.#drawing ??= requestAnimationFrame(() => {
        this.#drawing = undefined;
        this.#pad.frame();
      });
      return this.#pad.move(event.pointerId, at, event.timeStamp);
    }
    this.#pointer = this.#spot(at);
    // A button that went down elsewhere and is dragged in here is no press of the picture.
    if (this.#buttons !== 0) this.#pressed(event);
    const { controls, taking } = this.#session().state;
    if (controls || taking) this.#input(moveTo(this.#pointer));
  }

  #up(event: PointerEvent): void {
    if (event.pointerType !== "touch") return this.#pressed(event);
    clearTimeout(this.#resting);
    this.#fingers.delete(event.pointerId);
    this.#pad.up(event.pointerId, event.timeStamp);
  }

  #wheel(event: WheelEvent): void {
    event.preventDefault();
    const at = { x: event.clientX, y: event.clientY };
    // A trackpad's pinch comes as a wheel with Ctrl.
    if (event.ctrlKey) return this.#zoomed.wheel(at, Math.exp(-event.deltaY / 100));
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    this.#input(scrollBy(event.deltaX * unit, event.deltaY * unit, this.#spot(at)));
  }

  #key(event: KeyboardEvent, isDown: boolean): void {
    const { controls, taking } = this.#session().state;
    if (!controls && !taking) return;
    // Pasting is the browser's: the text comes with it.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "v") return;
    const pressed = ON_MAC && this.#session().state.system === "windows" ? forWindows(event) : event;
    const record = keyRecord(pressed, isDown, this.#modifiers);
    if (!record) return;
    event.preventDefault();
    event.stopPropagation();
    this.#input(record);
    if (isDown && this.#modifiers !== 0 && !/Shift|Control|Alt|Meta/.test(event.code)) this.setModifiers(0);
  }

  #typed(event: InputEvent): void {
    if (event.isComposing) return;
    this.#session().use();
    const text = this.field.value.replaceAll(FILLER, "");
    // Without a key event (a phone's keyboard) a deletion shows only by what is gone.
    if (event.inputType.startsWith("delete")) {
      this.#input(pressKey(0x2a, true, 0));
      this.#input(pressKey(0x2a, false, 0));
    } else if (this.#modifiers !== 0 && [...text].length === 1) {
      this.#input(shortcut(this.#modifiers, text.toLowerCase()));
      this.setModifiers(0);
    } else this.#session().type(text);
    this.field.value = FILLER;
  }
}
