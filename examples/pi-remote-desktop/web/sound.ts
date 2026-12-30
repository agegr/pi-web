// The computer's sound in the card. A browser plays nothing before the person has touched the page: the
// first touch of the picture turns it on, and the button turns it off.

import type { Heard } from "./speaker";

/** web/speaker.ts as a script, put here by bundle.mjs. */
declare const SPEAKER: string;

const FORMAT = { codec: "opus", sampleRate: 48_000, numberOfChannels: 2 };
const PACKET_US = 20_000;

export class Sound {
  /** An older Safari decodes pictures but no sound. */
  readonly isPossible = typeof AudioDecoder !== "undefined" && typeof AudioWorkletNode !== "undefined";
  readonly #onChange: () => void;
  #isMuted = false;
  #context: AudioContext | undefined;
  #speaker: AudioWorkletNode | undefined;
  #decoder: AudioDecoder | undefined;
  #time = 0;

  constructor(onChange: () => void) {
    this.#onChange = onChange;
  }

  /** Whether what comes is heard. */
  get isOn(): boolean {
    return !this.#isMuted && this.#speaker !== undefined && this.#context?.state === "running";
  }

  /** The person touched the page: from there on it may play, unless they turned it off. */
  wake(): void {
    if (this.#isMuted || !this.isPossible) return;
    if (!this.#context) this.#open();
    else if (this.#context.state !== "running") void this.#context.resume().catch(() => {});
  }

  mute(isMuted: boolean): void {
    this.#isMuted = isMuted;
    this.forget();
    if (isMuted) void this.#context?.suspend().catch(() => {});
    else this.wake();
    this.#onChange();
  }

  /** The next 20 ms, or nothing: quiet for now. */
  play(packet: Uint8Array<ArrayBuffer>): void {
    if (!this.isOn) return;
    if (packet.length === 0) {
      // After what is still being decoded.
      void this.#decoder?.flush().then(() => this.#say("quiet"), () => {});
      return;
    }
    if (this.#decoder?.state !== "configured") {
      this.#decoder = new AudioDecoder({ output: (sound) => this.#decoded(sound), error: () => {} });
      this.#decoder.configure(FORMAT);
    }
    this.#decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: this.#time, duration: PACKET_US, data: packet }));
    this.#time += PACKET_US;
  }

  /** What still waits to be played is over: of a picture that is gone. */
  forget(): void {
    this.#say("forget");
  }

  close(): void {
    this.#isMuted = true;
    if (this.#decoder?.state === "configured") this.#decoder.close();
    void this.#context?.close().catch(() => {});
  }

  #open(): void {
    const context = new AudioContext({ latencyHint: "interactive", sampleRate: FORMAT.sampleRate });
    this.#context = context;
    // A phone call stops it: the next touch goes on.
    context.addEventListener("statechange", this.#onChange);
    void context.resume().catch(() => {});
    const url = URL.createObjectURL(new Blob([SPEAKER], { type: "text/javascript" }));
    context.audioWorklet.addModule(url).then(() => {
      this.#speaker = new AudioWorkletNode(context, "speaker", { numberOfInputs: 0, outputChannelCount: [2] });
      this.#speaker.connect(context.destination);
      this.#onChange();
    }).catch((error: unknown) => console.error(error)).finally(() => URL.revokeObjectURL(url));
  }

  #decoded(sound: AudioData): void {
    const channels = Array.from({ length: sound.numberOfChannels }, (_, planeIndex) => {
      const channel = new Float32Array(sound.numberOfFrames);
      sound.copyTo(channel, { planeIndex, format: "f32-planar" });
      return channel;
    });
    sound.close();
    if (this.isOn) this.#speaker?.port.postMessage(channels satisfies Heard, channels.map(({ buffer }) => buffer));
  }

  #say(word: "quiet" | "forget"): void {
    this.#speaker?.port.postMessage(word satisfies Heard);
  }
}
