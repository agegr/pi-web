// From pi-roam-computer-use (MIT, Copyright (c) 2026 Mario Zechner).
// Draws a screen's stream on a canvas: video through the browser's own decoder (WebCodecs), only where a picture is new,
// and the lossless stills over it once a place is quiet. A still that newer video has drawn over is left out: another
// comes. What was drawn is told to the driver, which sends no more than a few pictures ahead of it. When the decoder
// fails it starts over with a key frame.

import { encodeFeedback, overlap, type Picture, parsePicture } from "./picture";

/** The codecs the driver may send, the better first. */
export type Codec = "hevc" | "h264";

/** What the browser is asked for each: levels high enough for every display, the second for decoders that stop there. */
const NAMES: Readonly<Record<Codec, readonly string[]>> = {
  hevc: ["hvc1.1.6.L186.B0", "hev1.1.6.L186.B0", "hvc1.1.6.L153.B0", "hev1.1.6.L153.B0"],
  h264: ["avc1.640034", "avc1.640033", "avc1.64002a"],
};

/** The video's colours, said here too: not every encoder writes them into its stream, and a guess shows against the stills. */
const COLOURS = { primaries: "bt709", transfer: "iec61966-2-1", matrix: "bt709", fullRange: false } as const;

/** The codecs this browser decodes, each with the configuration to use. */
export type Decodable = ReadonlyMap<Codec, VideoDecoderConfig>;

/** Asks the browser which of the driver's codecs it decodes; none without WebCodecs (an old browser, or no https). */
export async function decodableCodecs(): Promise<Decodable> {
  const found = new Map<Codec, VideoDecoderConfig>();
  if (typeof VideoDecoder === "undefined") return found;
  for (const codec of ["hevc", "h264"] as const) {
    for (const name of NAMES[codec]) {
      const config: VideoDecoderConfig = { codec: name, colorSpace: COLOURS, optimizeForLatency: true };
      const { supported } = await VideoDecoder.isConfigSupported(config).catch(() => ({ supported: false }));
      if (supported !== true) continue;
      found.set(codec, config);
      break;
    }
  }
  return found;
}

/** How many drawn pictures are remembered to tell an outdated still. */
const REMEMBERED = 120;

/** Draws one stream on one canvas. */
export class ScreenPlayer {
  readonly #canvas: HTMLCanvasElement;
  readonly #config: VideoDecoderConfig;
  readonly #send: (feedback: Uint8Array<ArrayBuffer>) => void;
  readonly #onDrawn: (captured: number) => void;
  readonly #onSize: (size: { readonly width: number; readonly height: number }) => void;
  #decoder: VideoDecoder | undefined;
  /** Pictures given to the decoder, by number, until it gives them back. */
  readonly #decoding = new Map<number, Picture>();
  /** The last pictures drawn: when each was captured and where it was new, nothing of the pictures themselves. */
  #drawn: Pick<Picture, "captured" | "places">[] = [];
  #video = 0;
  #still = 0;
  /** Nothing but a key frame can be decoded now. The first picture is one; after a failure one is asked for. */
  #needsKey = true;
  #asksKey = false;
  /** A still was left out though nothing says that newer video drew over it: the driver sends all of it sharp again. */
  #asksSharp = false;
  #shown = { width: 0, height: 0 };
  #closed = false;

  constructor(
    canvas: HTMLCanvasElement,
    config: VideoDecoderConfig,
    send: (feedback: Uint8Array<ArrayBuffer>) => void,
    onSize: (size: { readonly width: number; readonly height: number }) => void,
    /** A picture captured then (`Picture`) is drawn. */
    onDrawn: (captured: number) => void = () => {},
  ) {
    this.#canvas = canvas;
    this.#config = config;
    this.#send = send;
    this.#onSize = onSize;
    this.#onDrawn = onDrawn;
  }

  /** Takes video message `body`. */
  video(body: Uint8Array<ArrayBuffer>): void {
    const picture = parsePicture(body);
    if (this.#needsKey && !picture.isKey) return;
    this.#needsKey = false;
    this.#asksKey = false;
    this.#decoding.set(picture.number, picture);
    try {
      // The number goes in as the time and comes out with the picture.
      const chunk = {
        type: picture.isKey ? "key" : "delta",
        timestamp: picture.number,
        data: picture.data,
      } as const;
      this.#open().decode(new EncodedVideoChunk(chunk));
    } catch {
      this.#failed();
    }
  }

  /** Takes still message `body`. */
  async still(body: Uint8Array<ArrayBuffer>): Promise<void> {
    const picture = parsePicture(body);
    const bitmap = await createImageBitmap(new Blob([picture.data], { type: "image/png" })).catch(() => undefined);
    if (this.#closed) return bitmap?.close();
    const [place] = picture.places;
    // Older than everything remembered: whether something was drawn over it can't be said any more.
    const unknown = this.#drawn.length === REMEMBERED && this.#drawn[0]!.captured > picture.captured;
    const outdated =
      unknown ||
      this.#drawn.some(
        (later) => later.captured > picture.captured && later.places.some((one) => overlap(one, place!)),
      );
    this.#asksSharp = unknown;
    const sameSize = this.#canvas.width === picture.width && this.#canvas.height === picture.height;
    if (bitmap !== undefined && !outdated && sameSize) this.#context()?.drawImage(bitmap, place!.x, place!.y);
    bitmap?.close();
    this.#still = Math.max(this.#still, picture.number);
    this.#tell();
  }

  /** The picture is shown `width` by `height` pixels large from now on. */
  show(width: number, height: number): void {
    if (this.#shown.width === width && this.#shown.height === height) return;
    this.#shown = { width, height };
    this.#tell();
  }

  /** Ends it. */
  close(): void {
    this.#closed = true;
    this.#forget();
  }

  /** Lets go of the decoder and of what it has: another one starts from a key frame. */
  #forget(): void {
    if (this.#decoder?.state === "configured") this.#decoder.close();
    this.#decoder = undefined;
    this.#decoding.clear();
    this.#needsKey = true;
  }

  #open(): VideoDecoder {
    if (this.#decoder?.state === "configured") return this.#decoder;
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.#decoder === decoder) this.#draw(frame);
        frame.close();
      },
      error: () => {
        if (this.#decoder === decoder) this.#failed();
      },
    });
    decoder.configure(this.#config);
    this.#decoder = decoder;
    return decoder;
  }

  #draw(frame: VideoFrame): void {
    const picture = this.#decoding.get(frame.timestamp);
    this.#decoding.delete(frame.timestamp);
    if (picture === undefined) return;
    const { captured, width, height, places } = picture;
    if (this.#canvas.width !== width || this.#canvas.height !== height) {
      this.#canvas.width = width;
      this.#canvas.height = height;
      this.#onSize({ width, height });
    }
    const context = this.#context();
    for (const { x, y, width: w, height: h } of places) context?.drawImage(frame, x, y, w, h, x, y, w, h);
    this.#drawn = [...this.#drawn.slice(1 - REMEMBERED), { captured, places }];
    this.#video = Math.max(this.#video, picture.number);
    this.#tell();
    this.#onDrawn(captured);
  }

  #context(): CanvasRenderingContext2D | null {
    return this.#canvas.getContext("2d", { alpha: false, desynchronized: true });
  }

  /** The decoder can't go on: another one, from a key frame. */
  #failed(): void {
    if (this.#closed) return;
    this.#forget();
    this.#asksKey = true;
    this.#tell();
  }

  #tell(): void {
    if (this.#closed) return;
    const asks = { needsKey: this.#asksKey, needsSharp: this.#asksSharp };
    this.#asksSharp = false;
    this.#send(encodeFeedback({ video: this.#video, still: this.#still, ...asks, ...this.#shown }));
  }
}
