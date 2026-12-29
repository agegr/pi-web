// This computer's screen, for one card at a time. Whoever asks for the picture last has it; the card
// that had it before hears so and does not ask again by itself. One driver serves all of this
// process's sessions, and ends soon after the last card is gone.

import { Driver, Refusal } from "./driver";
import { Decoder, encode, encodeJson, frameBody, frameHead, KIND, type Message, parseJson } from "./frames";
import { Sound } from "./sound";

type Fields = Record<string, unknown>;

/** A card's channel as Pi Web hands it over (`onConnect` of the claim). */
export type Connection = { send(message: Uint8Array): boolean; close(): void };

const IDLE_MS = 60_000;
/** What is held down comes up when nothing is heard of it for this long: the card says so every second. */
const HELD_MS = 3000;
/** The input record that lets go of every button and key. */
const RELEASE = Uint8Array.of(7);

class Desktop {
  viewer: Viewer | null = null;
  #driver: Promise<Driver> | null = null;
  #idle: ReturnType<typeof setTimeout> | undefined;

  driver(): Promise<Driver> {
    clearTimeout(this.#idle);
    if (!this.#driver) {
      const starting: Promise<Driver> = Driver.start((why) => {
        if (this.#driver === starting) this.#driver = null;
        this.viewer?.driverEnded(why);
      });
      this.#driver = starting;
      starting.catch(() => { if (this.#driver === starting) this.#driver = null; });
    }
    return this.#driver;
  }

  /** The next use starts another one: only a new process sees a permission given meanwhile. */
  restart(): void {
    const before = this.#driver;
    this.#driver = null;
    before?.then((driver) => driver.close(), () => {});
  }

  /** `viewer` has the screen from now on. */
  show(viewer: Viewer): void {
    if (this.viewer === viewer) return;
    this.viewer?.shownElsewhere();
    this.viewer = viewer;
  }

  left(viewer: Viewer): void {
    if (this.viewer !== viewer) return;
    this.viewer = null;
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => this.restart(), IDLE_MS);
    this.#idle.unref();
  }
}

/** Shared by every session of the process, whichever copy of this module they run (/reload loads another). */
const DESKTOP = Symbol.for("pi-remote-desktop");
function desktop(): Desktop {
  const store = globalThis as Record<symbol, unknown>;
  return (store[DESKTOP] ??= new Desktop()) as Desktop;
}

/** One open card: what it asks, and the driver's stream it is shown. */
export class Viewer {
  readonly #connection: Connection;
  readonly #desktop = desktop();
  readonly #decoder = new Decoder((message) => this.#take(message));
  /** The driver's stream the card shows; its id is on every picture and all input. */
  #view: { id: number; driver: Driver } | null = null;
  /** Rises with each view asked for or ended: an answer to one before it counts no more. */
  #turn = 0;
  #held: ReturnType<typeof setTimeout> | undefined;
  /** The sound that goes with the view, while the card listens. */
  #sound: Sound | null = null;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  onMessage(message: Uint8Array): void {
    this.#decoder.push(message);
  }

  onClose(): void {
    this.#endView();
    this.#desktop.left(this);
  }

  shownElsewhere(): void {
    this.#endView();
    this.#news({ elsewhere: true });
  }

  driverEnded(why: Refusal): void {
    if (!this.#view) return;
    this.#endView();
    this.#news({ stopped: why.message });
  }

  /** An event of no view in particular. */
  #news(event: Fields): void {
    this.#connection.send(encodeJson(KIND.event, 0, event));
  }

  #take({ kind, id, body }: Message): void {
    if (kind === KIND.request) {
      void this.#answer(parseJson(body)).then(
        (fields) => this.#connection.send(encodeJson(KIND.answer, id, fields)),
        (error: unknown) => {
          const fields = error instanceof Refusal ? error.fields : { code: "failed", message: String(error) };
          this.#connection.send(encodeJson(KIND.failure, id, fields));
        },
      );
      return;
    }
    // Of a view that is over: the card has not heard so yet.
    if (!this.#view || this.#view.id !== id) return;
    if (kind === KIND.input || kind === KIND.feedback) this.#view.driver.write(encode(kind, id, body));
    else if (kind === KIND.holding) this.#holds(body[0] === 1);
  }

  async #answer(request: Fields): Promise<Fields> {
    switch (request.do) {
      case "view": return this.#show(request);
      case "unview":
        this.#endView();
        return {};
      case "control": {
        const view = this.#view;
        if (!view) throw new Refusal({ code: "gone", message: "this view has ended" });
        try {
          return await view.driver.ask({ do: "control", stream: view.id, on: request.on === true });
        } catch (error) {
          throw this.#refused(error);
        }
      }
      case "sound":
        this.#listen(request.on === true);
        return {};
      // Brings up macOS's own prompt and the right page of its settings, on that Mac's screen.
      case "permissions": return (await this.#desktop.driver()).ask({ do: "permissions", settings: true });
      case "ping": return this.#view ? this.#view.driver.ask({ do: "ping" }) : {};
      default: throw new Refusal({ code: "bad_request", message: `unknown request ${String(request.do)}` });
    }
  }

  async #show({ codecs, width, height, display }: Fields): Promise<Fields> {
    this.#endView();
    const turn = this.#turn;
    this.#desktop.show(this);
    try {
      const driver = await this.#desktop.driver();
      const over = () => new Refusal({ code: "stopped", message: "another view was asked for" });
      if (turn !== this.#turn) throw over();
      const { id, answer } = driver.stream(
        { do: "view", codecs, width, height, ...(typeof display === "number" ? { display } : {}) },
        (frame) => {
          this.#connection.send(frame);
          if (frameHead(frame).kind === KIND.event) this.#heard(parseJson(frameBody(frame)));
        },
      );
      this.#view = { id, driver };
      const fields = await answer;
      if (turn !== this.#turn) throw over();
      return { ...fields, view: id };
    } catch (error) {
      if (turn === this.#turn) this.#endView();
      throw this.#refused(error);
    }
  }

  /** The picture ends for a locked screen, or because someone at the Mac stopped it: so does the sound. */
  #heard(event: Fields): void {
    if (event.locked === true || event.stopped !== undefined) this.#listen(false);
  }

  #listen(on: boolean): void {
    if (!on) {
      this.#sound?.close();
      this.#sound = null;
      return;
    }
    if (!this.#view) throw new Refusal({ code: "gone", message: "this view has ended" });
    if (this.#sound) return;
    const { id } = this.#view;
    const sound = new Sound(
      (packet) => this.#connection.send(encode(KIND.sound, id, packet)),
      (why) => {
        if (this.#sound !== sound) return;
        this.#sound = null;
        this.#news({ silent: why });
      },
    );
    this.#sound = sound;
  }

  #refused(error: unknown): unknown {
    if (error instanceof Refusal && error.fields.code === "not_permitted") {
      this.#endView();
      this.#desktop.restart();
    }
    return error;
  }

  #holds(isHeld: boolean): void {
    clearTimeout(this.#held);
    if (!isHeld) return;
    this.#held = setTimeout(() => {
      if (!this.#view) return;
      this.#view.driver.write(encode(KIND.input, this.#view.id, RELEASE));
      this.#news({ released: true });
    }, HELD_MS);
  }

  #endView(): void {
    this.#turn += 1;
    clearTimeout(this.#held);
    this.#listen(false);
    this.#view?.driver.endStream(this.#view.id);
    this.#view = null;
  }
}
