// The driver's protocol (docs/protocol.md of pi-roam-computer-use, from which this file is adapted;
// MIT, Copyright (c) 2026 Mario Zechner): frames of a length, a kind, an id and a body. The card and
// the extension speak it too, one frame to a message of the card's channel, so that pictures and
// input pass through as they are.

/** The version in a driver's first message. */
export const PROTOCOL = 2;

export const KIND = {
  hello: 1,
  request: 2,
  answer: 3,
  failure: 4,
  bytes: 5,
  event: 6,
  video: 7,
  still: 8,
  input: 9,
  feedback: 10,
  /** Whether the person holds a button or key down, again and again while they do: from the card to the extension only. */
  holding: 12,
  /** 20 ms of the computer's sound as an Opus packet, or nothing where it falls quiet: from the sound helper, not the driver. */
  sound: 13,
} as const;

/** In a frame's kind: more of the message follows. */
const MORE = 0x80;
const FRAME_MAX = 1 << 20;
const MESSAGE_MAX = 64 << 20;
/** The size of a long message's pieces. */
const PIECE = 64 << 10;
/** The bytes before a frame's body: its length, its kind and its id. */
const HEAD = 9;

/** One message, put together from its pieces. */
export type Message = { kind: number; id: number; body: Uint8Array<ArrayBuffer> };

/** Message `kind` of `id` as the frames that carry it, one after the other. */
export function encode(kind: number, id: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const pieces = Math.max(1, Math.ceil(body.length / PIECE));
  const out = new Uint8Array(body.length + pieces * HEAD);
  const view = new DataView(out.buffer);
  for (let piece = 0, at = 0; piece < pieces; piece++) {
    const part = body.subarray(piece * PIECE, (piece + 1) * PIECE);
    view.setUint32(at, part.length + HEAD - 4, true);
    out[at + 4] = piece < pieces - 1 ? kind | MORE : kind;
    view.setUint32(at + 5, id, true);
    out.set(part, at + HEAD);
    at += HEAD + part.length;
  }
  return out;
}

export const encodeJson = (kind: number, id: number, fields: object): Uint8Array<ArrayBuffer> =>
  encode(kind, id, new TextEncoder().encode(JSON.stringify(fields)));

export const parseJson = (body: Uint8Array): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;

/** The kind and id a whole frame names, and whether it is all of its message (a later piece says so too). */
export function frameHead(frame: Uint8Array): { kind: number; id: number; last: boolean } {
  return {
    kind: frame[4] & ~MORE,
    id: new DataView(frame.buffer, frame.byteOffset).getUint32(5, true),
    last: (frame[4] & MORE) === 0,
  };
}

/** What a whole frame carries. */
export const frameBody = (frame: Uint8Array): Uint8Array => frame.subarray(HEAD);

/** Puts a stream of bytes, chunked anyhow, back together into messages. */
export class Decoder {
  readonly #take: (message: Message) => void;
  /** Takes a frame as it is, when it answers so: what only passes through is never put together. */
  readonly #pass: (frame: Uint8Array<ArrayBuffer>) => boolean;
  #chunks: Uint8Array[] = [];
  #length = 0;
  /** Pieces of messages that are not whole yet, by kind and id. */
  readonly #parts = new Map<string, { pieces: Uint8Array[]; size: number }>();

  constructor(take: (message: Message) => void, pass: (frame: Uint8Array<ArrayBuffer>) => boolean = () => false) {
    this.#take = take;
    this.#pass = pass;
  }

  /** Takes the next bytes. Throws when they break the protocol: the stream can't be read any further. */
  push(chunk: Uint8Array): void {
    this.#chunks.push(chunk);
    this.#length += chunk.length;
    while (this.#length >= 4) {
      const head = this.#peek(4);
      const length = new DataView(head.buffer, head.byteOffset).getUint32(0, true);
      if (length < HEAD - 4 || length > FRAME_MAX) throw new Error(`a frame of ${length} bytes`);
      if (this.#length < length + 4) return;
      this.#frame(this.#read(length + 4));
    }
  }

  /** Forgets what is unfinished of the pictures of views before `view`: their rest may never come. */
  forgetBefore(view: number): void {
    for (const key of [...this.#parts.keys()]) {
      const [kind, id] = key.split(" ").map(Number);
      if ((kind === KIND.video || kind === KIND.still) && id < view) this.#parts.delete(key);
    }
  }

  #frame(frame: Uint8Array<ArrayBuffer>): void {
    if (this.#pass(frame)) return;
    const { kind, id, last } = frameHead(frame);
    const body = frame.subarray(HEAD);
    const key = `${kind} ${id}`;
    const parts = this.#parts.get(key) ?? { pieces: [], size: 0 };
    parts.pieces.push(body);
    parts.size += body.length;
    // An empty piece brings its message no nearer to its end.
    if (parts.size > MESSAGE_MAX || (!last && body.length === 0)) throw new Error("a message without end");
    if (!last) {
      this.#parts.set(key, parts);
      return;
    }
    this.#parts.delete(key);
    if (parts.pieces.length === 1) return this.#take({ kind, id, body });
    const whole = new Uint8Array(parts.size);
    let at = 0;
    for (const piece of parts.pieces) {
      whole.set(piece, at);
      at += piece.length;
    }
    this.#take({ kind, id, body: whole });
  }

  /** The next `length` bytes, left where they are. */
  #peek(length: number): Uint8Array {
    if (this.#chunks[0].length < length) this.#chunks = [joined(this.#chunks)];
    return this.#chunks[0].subarray(0, length);
  }

  /** Takes the next `length` bytes, in a buffer of their own. */
  #read(length: number): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(length);
    let at = 0;
    while (at < length) {
      const chunk = this.#chunks[0];
      const part = chunk.subarray(0, length - at);
      out.set(part, at);
      at += part.length;
      if (part.length === chunk.length) this.#chunks.shift();
      else this.#chunks[0] = chunk.subarray(part.length);
    }
    this.#length -= length;
    return out;
  }
}

function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
