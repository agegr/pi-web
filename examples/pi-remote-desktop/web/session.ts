// The screen while its card is open (adapted from screen-session.ts and screen-link.ts of
// pi-roam-computer-use; MIT, Copyright (c) 2026 Mario Zechner): the channel to the extension, the
// player on the canvas, and whether the person controls the screen. It asks for pictures only while
// the page is seen, and starts by watching: the first press takes the control. What may no longer be
// seen is taken off the canvas at once.

import { Decoder, encode, encodeJson, KIND, type Message, parseJson } from "../frames";
import { letGo, type Spot, typeText } from "./input";
import { type Codec, decodableCodecs, ScreenPlayer } from "./player";
import type { Sound } from "./sound";

type Fields = Record<string, unknown>;
export type Size = { readonly width: number; readonly height: number };
export type Display = { readonly display: number; readonly name: string; readonly main: boolean };

/** The card's binary channel, as Pi Web's frame gives it. */
export type Channel = { send(bytes: Uint8Array): boolean; close(): void };
export type Connect = (handlers: { onOpen(): void; onMessage(bytes: Uint8Array<ArrayBuffer>): void; onClose(): void }) => Channel | null;

/** What stands in the way, `code` as the driver's or the extension's. */
export type Problem = { readonly code: string; readonly message: string; readonly permissions?: readonly string[]; readonly holder?: string };

/** Something the person did that did not happen, said for a moment. */
export type Passing = "inUse" | "tooSlow" | "tooLong" | "released" | "noSound" | "administrator";

export type State = {
  readonly link: "connecting" | "open" | "lost";
  /** The picture's size, once there is one. */
  readonly size?: Size;
  readonly controls: boolean;
  /** The person did something in the picture, and the control for it is on its way. */
  readonly taking: boolean;
  /** Someone at the computer uses its mouse or keyboard: nothing from here counts meanwhile. */
  readonly used: boolean;
  readonly locked: boolean;
  readonly system: "macos" | "windows";
  readonly displays: readonly Display[];
  readonly display?: number;
  /** The left button is down there. */
  readonly holds: boolean;
  /** Where the text cursor is there, where the app says so. */
  readonly caret?: Spot;
  /** How often in a row the pictures were asked for again because none came. */
  readonly tries: number;
  /** Why the last try failed, where the computer said so. */
  readonly why?: string;
  /** A person has to do something first. */
  readonly problem?: Problem;
  readonly passing?: Passing;
};

/** How long a hidden page keeps its pictures: a glance at another app starts nothing over. */
const HIDDEN_MS = 3000;
/** How long the first picture may take, and how much longer after each time, up to the most. */
const PATIENCE_MS = { first: 10_000, more: 5000, most: 30_000 };
/** How soon what ended or was refused is asked for again: soon, then ever later, up to the last. */
const AGAIN_MS = [500, 2000, 5000, 10_000];
/** What asking again does not change. */
const FINAL = new Set(["not_permitted", "bad_request", "no_codecs", "no_driver", "stopped_there", "elsewhere"]);
/** How long what a person did waits for the control it asked for: later the picture may be another. */
const TAKING_MS = 1500;
const PASSING_MS = 2500;
const HOLDING_MS = 1000;
/** Keeps the driver from ending itself, and notices one that hangs. */
const PING_MS = 60_000;

class Refused extends Error {
  readonly problem: Problem;
  constructor(fields: Fields) {
    super(String(fields.message));
    this.problem = {
      code: String(fields.code ?? "failed"),
      message: String(fields.message ?? ""),
      ...(Array.isArray(fields.permissions) && { permissions: fields.permissions.map(String) }),
      ...(typeof fields.holder === "string" && { holder: fields.holder }),
    };
  }
}

type Coming = { readonly view: number; readonly kind: "video" | "still"; readonly body: Uint8Array<ArrayBuffer> };
/** The number of a view is on its pictures and on all input: what is of another is dropped, on both sides. */
type View =
  | { readonly kind: "none" }
  | { readonly kind: "asked"; readonly early: Coming[] }
  | { readonly kind: "shown"; readonly number: number; readonly player: ScreenPlayer };
type Taking = { readonly view: number; readonly since: number; readonly records: Uint8Array[] };

export class ScreenSession {
  readonly #connect: Connect;
  readonly #canvas: HTMLCanvasElement;
  readonly #shown: () => Size;
  readonly #onChange: (state: State) => void;
  readonly #onPointer: (at: Spot, shape: string) => void;
  readonly #sound: Sound;
  /** The sound is asked for, of this view and of each one after it. */
  #listens = false;
  #state: State = { link: "connecting", system: "macos", controls: false, taking: false, used: false, locked: false, displays: [], holds: false, tries: 0 };
  #channel: Channel | null = null;
  #decoder = new Decoder((message) => this.#message(message));
  readonly #waiting = new Map<number, { resolve(fields: Fields): void; reject(error: Error): void }>();
  #last = 0;
  #view: View = { kind: "none" };
  /** Rises with each view asked for or ended: only the newest gets a player. */
  #turn = 0;
  /** Rises with each asking for control and each loss of it, likewise. */
  #controlTurn = 0;
  #taking: Taking | undefined;
  readonly #held = { buttons: new Set<number>(), keys: new Set<number>() };
  #drops = 0;
  #stopped = false;
  #timers: { hidden?: Timer; again?: Timer; reconnect?: Timer; passing?: Timer; holding?: Timer; ping?: Timer } = {};

  constructor(
    connect: Connect,
    canvas: HTMLCanvasElement,
    /** How large the picture shows now, in the device's pixels. */
    shown: () => Size,
    onChange: (state: State) => void,
    /** The host's own pointer is there now, and looks like that. */
    onPointer: (at: Spot, shape: string) => void,
    sound: Sound,
  ) {
    this.#connect = connect;
    this.#canvas = canvas;
    this.#shown = shown;
    this.#onChange = onChange;
    this.#onPointer = onPointer;
    this.#sound = sound;
  }

  get state(): State {
    return this.#state;
  }

  start(): void {
    document.addEventListener("visibilitychange", this.#seen);
    this.#open();
  }

  stop(): void {
    this.#stopped = true;
    document.removeEventListener("visibilitychange", this.#seen);
    for (const timer of Object.values(this.#timers)) clearTimeout(timer);
    this.#end();
    this.#channel?.close();
  }

  // ---- the channel

  #open(): void {
    if (this.#stopped) return;
    this.#decoder = new Decoder((message) => this.#message(message));
    this.#channel = this.#connect({
      onOpen: () => {
        this.#drops = 0;
        this.#change({ link: "open" });
        this.#timers.ping = setInterval(() => void this.#ask({ do: "ping" }).catch(() => {}), PING_MS);
        this.#seen();
      },
      onMessage: (bytes) => this.#decoder.push(bytes),
      onClose: () => this.#lost(),
    });
  }

  #lost(): void {
    this.#channel = null;
    clearInterval(this.#timers.ping);
    for (const { reject } of [...this.#waiting.values()]) reject(new Error("not connected"));
    this.#waiting.clear();
    this.#change({ link: "lost", controls: false, locked: false, used: false, why: undefined });
    this.#blank();
    clearTimeout(this.#timers.reconnect);
    this.#timers.reconnect = setTimeout(() => this.#open(), AGAIN_MS[Math.min(this.#drops++, AGAIN_MS.length - 1)]);
  }

  #ask(request: Fields): Promise<Fields> {
    const id = ++this.#last;
    return new Promise((resolve, reject) => {
      if (this.#channel?.send(encodeJson(KIND.request, id, request)) !== true) return reject(new Error("not connected"));
      this.#waiting.set(id, { resolve, reject });
    });
  }

  #send(kind: number, body: Uint8Array, view: number): void {
    this.#channel?.send(encode(kind, view, body));
  }

  #message({ kind, id, body }: Message): void {
    switch (kind) {
      case KIND.answer:
      case KIND.failure: {
        const waiting = this.#waiting.get(id);
        this.#waiting.delete(id);
        if (kind === KIND.answer) waiting?.resolve(parseJson(body));
        else waiting?.reject(new Refused(parseJson(body)));
        return;
      }
      case KIND.video: return this.#picture({ view: id, kind: "video", body });
      case KIND.still: return this.#picture({ view: id, kind: "still", body });
      case KIND.sound: {
        if (this.#view.kind === "shown" && id === this.#view.number) this.#sound.play(body as Uint8Array<ArrayBuffer>);
        return;
      }
      case KIND.event: return this.#event(id, parseJson(body));
    }
  }

  #event(view: number, event: Fields): void {
    // View 0: the extension's own news.
    if (view !== 0 && this.#view.kind === "shown" && view !== this.#view.number) return;
    if (event.elsewhere === true) {
      this.#blank();
      this.#change({ controls: false, problem: { code: "elsewhere", message: "" } });
      return;
    }
    if (event.silent !== undefined) this.#silent();
    if (event.released === true) {
      this.#hold(letGo());
      this.#pass("released");
    }
    if (event.used !== undefined) this.#change({ used: event.used === true });
    if (event.used === true) this.#hold(letGo());
    if (event.controls === false) this.#change({ controls: false });
    if (event.late === true) this.#pass("tooSlow");
    if (Array.isArray(event.pointer)) this.#onPointer(spotOf(event.pointer), String(event.shape ?? "arrow"));
    if (Array.isArray(event.caret)) this.#change({ caret: spotOf(event.caret) });
    if (event.locked !== undefined) this.#lock(event.locked === true);
    if (event.stopped !== undefined) {
      this.#blank();
      this.#change({ controls: false });
      const message = String(event.stopped);
      this.#trouble({ code: event.byPerson === true ? "stopped_there" : "stopped", message });
    }
  }

  // ---- the pictures

  /** Asks for the pictures, of display `display` from now on where one is given. */
  async view(display = this.#state.display): Promise<void> {
    this.#blank();
    this.#change({ locked: false, controls: false, problem: undefined, ...(display !== undefined && { display }) });
    if (document.hidden || this.#state.link !== "open") return;
    const turn = this.#turn;
    this.#view = { kind: "asked", early: [] };
    this.#askAgain(Math.min(PATIENCE_MS.first + PATIENCE_MS.more * this.#state.tries, PATIENCE_MS.most));
    const codecs = await decodableCodecs();
    if (turn !== this.#turn) return;
    if (codecs.size === 0) return this.#trouble({ code: "no_codecs", message: "" });
    try {
      const answer = await this.#ask({
        do: "view",
        codecs: [...codecs.keys()],
        ...this.#shown(),
        ...(display !== undefined && { display }),
      });
      if (turn !== this.#turn) return;
      // Locked while it was asked for: it is over, and says when the screen is unlocked.
      if (this.#state.locked) return this.#end();
      this.#play(Number(answer.view), codecs.get(answer.codec as Codec)!);
      this.#change({ displays: answer.displays as Display[], system: answer.system === "windows" ? "windows" : "macos" });
    } catch (error) {
      if (turn === this.#turn && error instanceof Refused) this.#trouble(error.problem);
    }
  }

  /** Brings up macOS's own prompts and settings on the Mac. */
  async askPermission(): Promise<void> {
    await this.#ask({ do: "permissions" }).catch(() => {});
  }

  #play(number: number, config: VideoDecoderConfig): void {
    const early = this.#view.kind === "asked" ? this.#view.early : [];
    const player = new ScreenPlayer(
      this.#canvas,
      config,
      (feedback) => this.#send(KIND.feedback, feedback, number),
      (size) => {
        clearTimeout(this.#timers.again);
        this.#change({ size, tries: 0, why: undefined });
      },
    );
    this.#view = { kind: "shown", number, player };
    this.#decoder.forgetBefore(number);
    this.resized();
    for (const picture of early) this.#picture(picture);
    if (this.#listens) this.#askSound();
  }

  /** The sound can be heard here now, or not any more: the host records it only meanwhile. */
  listen(on: boolean): void {
    if (on === this.#listens) return;
    this.#listens = on;
    if (this.#view.kind === "shown") this.#askSound();
  }

  #askSound(): void {
    this.#ask({ do: "sound", on: this.#listens }).catch((error: unknown) => {
      // Of a view that is over: the next one asks again.
      if (error instanceof Refused && error.problem.code !== "gone") this.#silent();
    });
  }

  /** Audio is unavailable. The picture goes on, and the button asks again. */
  #silent(): void {
    this.#sound.mute(true);
    this.#pass("noSound");
  }

  #picture(picture: Coming): void {
    if (this.#view.kind === "asked") this.#view.early.push(picture);
    else if (this.#view.kind === "shown" && picture.view === this.#view.number) void this.#view.player[picture.kind](picture.body);
  }

  /** The picture shows larger or smaller now. */
  resized(): void {
    const { width, height } = this.#shown();
    if (this.#view.kind === "shown") this.#view.player.show(width, height);
  }

  #lock(locked: boolean): void {
    const isAsked = this.#view.kind === "asked";
    // The answer to one asked for is still to come.
    if (locked && !isAsked) this.#blank();
    this.#change({ locked, ...(locked && { controls: false }) });
    if (!locked) void this.view();
  }

  /** The page is seen, or the channel is there: the pictures are asked for where that is still to do. */
  readonly #seen = (): void => {
    clearTimeout(this.#timers.hidden);
    if (!document.hidden) {
      const { link, locked, problem } = this.#state;
      if (link === "open" && this.#view.kind === "none" && !locked && !problem) void this.view();
      return;
    }
    this.#timers.hidden = setTimeout(() => {
      this.#blank();
      // Nobody tells a page without a view when the screen is unlocked: it asks once it is seen again.
      this.#change({ controls: false, locked: false });
      void this.#ask({ do: "unview" }).catch(() => {});
    }, HIDDEN_MS);
  };

  #end(): void {
    this.#turn += 1;
    clearTimeout(this.#timers.again);
    if (this.#view.kind === "shown") this.#view.player.close();
    this.#sound.forget();
    this.#view = { kind: "none" };
  }

  /** Ends the pictures and takes the last one off the page. */
  #blank(): void {
    this.#end();
    this.#canvas.width = 0;
    this.#change({ size: undefined, caret: undefined });
  }

  #askAgain(ms: number, why?: string): void {
    clearTimeout(this.#timers.again);
    this.#timers.again = setTimeout(() => {
      const { size, locked, link, tries } = this.#state;
      if (size !== undefined || locked || link !== "open" || document.hidden) return;
      this.#change({ tries: tries + 1, why });
      void this.view();
    }, ms);
  }

  /** There are no pictures, because of `problem`: it stands where only a person can change it, else it is tried again. */
  #trouble(problem: Problem): void {
    // view() had set it for a picture that never comes.
    clearTimeout(this.#timers.again);
    // Of a view that never was nobody hears an unlock either: it is asked for again and again.
    if (problem.code === "locked") this.#change({ locked: true });
    else this.#change({ locked: false, ...(FINAL.has(problem.code) && { problem }) });
    if (problem.code === "locked") {
      this.#timers.again = setTimeout(() => { if (!document.hidden && this.#state.locked) void this.view(); }, 5000);
    } else if (!FINAL.has(problem.code)) this.#askAgain(AGAIN_MS[Math.min(this.#state.tries, AGAIN_MS.length - 1)], problem.message);
  }

  // ---- the person's hands

  /** Asks to control the screen, or gives it back: that counts at once. */
  async control(on: boolean): Promise<void> {
    if (!on) this.#change({ controls: false });
    const turn = ++this.#controlTurn;
    try {
      const { controls } = await this.#ask({ do: "control", on });
      if (turn === this.#controlTurn) this.#change({ controls: controls === true });
    } catch (error) {
      if (turn !== this.#controlTurn) return;
      this.#change({ controls: false });
      if (!(error instanceof Refused) || error.problem.code === "gone") return;
      // Windows can keep showing an elevated window while refusing input to it.
      if (this.#state.system === "windows" && error.problem.code === "unsupported") return this.#pass("administrator");
      this.#blank();
      this.#change({ problem: error.problem });
    }
  }

  /** The person does something in the picture: they control the screen from here on. What they do until then waits. */
  use(): void {
    if (this.#state.controls || this.#taking || !this.#state.size || this.#view.kind !== "shown") return;
    const taking: Taking = { view: this.#view.number, since: performance.now(), records: [] };
    this.#taking = taking;
    this.#change({ taking: true });
    void this.control(true).then(() => {
      if (this.#taking !== taking) return;
      this.#taking = undefined;
      this.#change({ taking: false });
      if (!this.#state.controls || taking.records.length === 0) return;
      const stands = this.#view.kind === "shown" && this.#view.number === taking.view;
      if (stands && performance.now() - taking.since < TAKING_MS) for (const record of taking.records) this.input(record);
      else this.#pass("tooSlow");
    });
  }

  /** Sends what the person did, while they control the screen and see it. */
  input(record: Uint8Array): void {
    if (this.#taking) {
      this.#taking.records.push(record);
      return;
    }
    if (!this.#state.controls || !this.#state.size || this.#view.kind !== "shown") return;
    // A move alone says nothing: they may only wait for the other to finish.
    if (this.#state.used && record[0] !== 1 && record[0] !== 7) this.#pass("inUse");
    this.#send(KIND.input, record, this.#view.number);
    this.#hold(record);
  }

  type(text: string): void {
    const record = typeText(text);
    if (record === "too long") this.#pass("tooLong");
    else if (record) this.input(record);
  }

  /** Notes what `record` presses or lets go. While anything is held the extension hears so again and again: else it comes up. */
  #hold(record: Uint8Array): void {
    const [type, second, third, fourth] = record;
    const before = this.#held.buttons.size + this.#held.keys.size > 0;
    if (type === 7) for (const held of Object.values(this.#held)) held.clear();
    if (type === 2) this.#held.buttons[third === 0 ? "delete" : "add"](second);
    if (type === 4) this.#held.keys[second === 0 ? "delete" : "add"](third | (fourth << 8));
    const holds = this.#held.buttons.has(0);
    if (holds !== this.#state.holds) this.#change({ holds });
    const now = this.#held.buttons.size + this.#held.keys.size > 0;
    if (now === before) return;
    this.#sayHolding(now);
  }

  #sayHolding(isHeld: boolean): void {
    clearInterval(this.#timers.holding);
    const say = () => {
      if (this.#view.kind === "shown") this.#send(KIND.holding, Uint8Array.of(isHeld ? 1 : 0), this.#view.number);
    };
    say();
    if (isHeld) this.#timers.holding = setInterval(say, HOLDING_MS);
  }

  #pass(passing: Passing): void {
    clearTimeout(this.#timers.passing);
    this.#change({ passing });
    this.#timers.passing = setTimeout(() => this.#change({ passing: undefined }), PASSING_MS);
  }

  #change(part: Partial<State>): void {
    if (part.controls === false) {
      this.#taking = undefined;
      this.#controlTurn += 1;
      part = { taking: false, holds: false, ...part };
      if (this.#held.buttons.size + this.#held.keys.size > 0) {
        for (const held of Object.values(this.#held)) held.clear();
        this.#sayHolding(false);
      }
    }
    this.#state = { ...this.#state, ...part };
    if (!this.#stopped) this.#onChange(this.#state);
  }
}

type Timer = ReturnType<typeof setTimeout>;

const spotOf = ([x, y]: unknown[]): Spot => ({ x: Number(x) / 65_535, y: Number(y) / 65_535 });
