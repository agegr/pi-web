// From pi-roam-computer-use (MIT, Copyright (c) 2026 Mario Zechner).
// The pictures of a screen's stream as the page gets them (`docs/protocol.md`, "The live view"): their header, and what
// the viewer sends back. Pure: `screen-player.ts` decodes and draws.

/** A place in the picture, in its pixels. */
export type Rectangle = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** A video picture or a still, its data left as it came. */
export type Picture = {
  readonly number: number;
  /** When it was captured, in microseconds of the computer's clock. */
  readonly captured: number;
  /** The whole screen as it is sent. */
  readonly width: number;
  readonly height: number;
  readonly isKey: boolean;
  /** Where it is new. */
  readonly places: readonly Rectangle[];
  readonly data: Uint8Array<ArrayBuffer>;
};

const HEADER = 20;
const PLACE = 8;

/** Picture message `body` taken apart. */
export function parsePicture(body: Uint8Array<ArrayBuffer>): Picture {
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const count = view.getUint16(18, true);
  const places = Array.from({ length: count }, (_, index) => {
    const at = HEADER + index * PLACE;
    return {
      x: view.getUint16(at, true),
      y: view.getUint16(at + 2, true),
      width: view.getUint16(at + 4, true),
      height: view.getUint16(at + 6, true),
    };
  });
  return {
    number: view.getUint32(0, true),
    captured: Number(view.getBigUint64(4, true)),
    width: view.getUint16(12, true),
    height: view.getUint16(14, true),
    isKey: (view.getUint8(17) & 1) !== 0,
    places,
    data: body.subarray(HEADER + count * PLACE),
  };
}

/** What a viewer tells the driver: what it drew, what it needs, and how large it shows the picture. */
export type Feedback = {
  readonly video: number;
  readonly still: number;
  /** Send a key frame: nothing else can be decoded. */
  readonly needsKey: boolean;
  /** Send everything sharp again. */
  readonly needsSharp: boolean;
  readonly width: number;
  readonly height: number;
};

/** `feedback` as its message's body. */
export function encodeFeedback({
  video,
  still,
  needsKey,
  needsSharp,
  width,
  height,
}: Feedback): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(18);
  const view = new DataView(body.buffer);
  view.setUint32(0, video, true);
  view.setUint32(4, still, true);
  view.setUint8(8, (needsKey ? 1 : 0) | (needsSharp ? 2 : 0));
  view.setUint16(10, Math.min(width, 0xffff), true);
  view.setUint16(12, Math.min(height, 0xffff), true);
  return body;
}

/** Whether `a` and `b` share a pixel. */
export function overlap(a: Rectangle, b: Rectangle): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
