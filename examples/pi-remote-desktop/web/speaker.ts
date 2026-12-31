// Plays the sound as it comes, on the browser's audio thread (an AudioWorklet): some of it waits, so
// that a network that is late for a moment is not heard, and never so much that the sound falls
// behind the picture for good. bundle.mjs makes this file a text of its own.

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: unknown): void;

/** 20 ms, a Float32Array for each channel; `"quiet"`: nothing comes for now; `"forget"`: what waits is of no use any more. */
export type Heard = Float32Array[] | "quiet" | "forget";

const MS = 48;
/** How much waits before it plays: more each time the network was too late, slowly less while it is not. */
const WAIT = { first: 100 * MS, least: 60 * MS, most: 500 * MS, more: 60 * MS, less: 20 * MS };
const STEADY = 20_000 * MS;
/** More than that beyond it came late all at once: the oldest is left out. */
const SPARE = 200 * MS;

class Speaker extends AudioWorkletProcessor {
  #chunks: Float32Array[][] = [];
  /** How far the first chunk has played. */
  #at = 0;
  #waiting = 0;
  #wait = WAIT.first;
  #isPlaying = false;
  #isQuiet = true;
  #steady = 0;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<Heard>) => this.#take(data);
  }

  #take(heard: Heard): void {
    if (heard === "quiet") {
      this.#isQuiet = true;
      return;
    }
    if (heard === "forget") {
      this.#drop(0);
      this.#isPlaying = false;
      this.#isQuiet = true;
      return;
    }
    this.#isQuiet = false;
    this.#chunks.push(heard);
    this.#waiting += heard[0].length;
    if (this.#waiting > this.#wait + SPARE) this.#drop(this.#wait);
  }

  /** Leaves out the oldest, whole chunks, until no more than `keep` waits. */
  #drop(keep: number): void {
    while (this.#chunks.length > 0 && this.#waiting > keep) {
      this.#waiting -= this.#chunks[0][0].length - this.#at;
      this.#chunks.shift();
      this.#at = 0;
    }
  }

  process(_inputs: unknown, [output]: Float32Array[][]): boolean {
    const length = output[0].length;
    const starts = !this.#isPlaying;
    if (starts) {
      // The last of it before a pause plays however little it is.
      if (this.#waiting === 0 || (this.#waiting < this.#wait && !this.#isQuiet)) return true;
      this.#isPlaying = true;
    }
    const ends = this.#waiting <= length;
    const count = Math.min(length, this.#waiting);
    for (let i = 0; i < count; i++) {
      const chunk = this.#chunks[0];
      // No click where it starts and where it ends.
      const gain = starts ? i / count : ends ? 1 - (i + 1) / count : 1;
      for (let n = 0; n < output.length; n++) output[n][i] = gain * (chunk[n] ?? chunk[0])[this.#at];
      this.#at += 1;
      if (this.#at === chunk[0].length) {
        this.#chunks.shift();
        this.#at = 0;
      }
    }
    this.#waiting -= count;
    if (ends) {
      this.#isPlaying = false;
      this.#steady = 0;
      if (!this.#isQuiet) this.#wait = Math.min(this.#wait + WAIT.more, WAIT.most);
    } else if ((this.#steady += length) >= STEADY) {
      this.#steady = 0;
      this.#wait = Math.max(this.#wait - WAIT.less, WAIT.least);
    }
    return true;
  }
}

registerProcessor("speaker", Speaker);
