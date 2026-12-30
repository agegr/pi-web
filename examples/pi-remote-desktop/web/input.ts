// From pi-roam-computer-use (MIT, Copyright (c) 2026 Mario Zechner).
// What a viewer does with a screen, as the driver's input records (`docs/protocol.md`, "Input"): the pointer over the
// picture, the wheel, keys by their place on the keyboard, text as it is. Pure but for the events it is given.

/** The longest text in one record: the computer takes seconds to type it. */
export const TEXT_BYTES = 20_000;

/** A point of the picture, from 0 to 1 each way. */
export type Spot = { readonly x: number; readonly y: number };

/** Modifier keys, as the protocol's bits. */
export const SHIFT = 1;
export const CTRL = 2;
export const ALT = 4;
export const CMD = 8;

/** The mouse's buttons, as the protocol numbers them. */
export type MouseButton = 0 | 1 | 2;

/** Records one after the other. */
function record(length: number, write: (view: DataView) => void): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(length);
  write(new DataView(body.buffer));
  return body;
}

/** A place as the protocol counts it: 0 to 65535 over the picture. */
export const along = (part: number) => Math.round(Math.min(Math.max(part, 0), 1) * 65_535);

export function moveTo({ x, y }: Spot): Uint8Array<ArrayBuffer> {
  return record(5, (view) => {
    view.setUint8(0, 1);
    view.setUint16(1, along(x), true);
    view.setUint16(3, along(y), true);
  });
}

export function press(button: MouseButton, down: boolean, clicks: number, { x, y }: Spot): Uint8Array<ArrayBuffer> {
  return record(8, (view) => {
    view.setUint8(0, 2);
    view.setUint8(1, button);
    view.setUint8(2, down ? 1 : 0);
    view.setUint8(3, clicks);
    view.setUint16(4, along(x), true);
    view.setUint16(6, along(y), true);
  });
}

const short = (value: number) => Math.round(Math.min(Math.max(value, -32_768), 32_767));

/** Scrolls by points, down and right positive. */
export function scrollBy(dx: number, dy: number, { x, y }: Spot): Uint8Array<ArrayBuffer> {
  return record(9, (view) => {
    view.setUint8(0, 3);
    view.setInt16(1, short(dx), true);
    view.setInt16(3, short(dy), true);
    view.setUint16(5, along(x), true);
    view.setUint16(7, along(y), true);
  });
}

/** Key `usage` (USB HID, page 7) down or up. */
export function pressKey(usage: number, down: boolean, modifiers: number): Uint8Array<ArrayBuffer> {
  return record(5, (view) => {
    view.setUint8(0, 4);
    view.setUint8(1, down ? 1 : 0);
    view.setUint16(2, usage, true);
    view.setUint8(4, modifiers);
  });
}

/** Types `text` in one piece; none for no text; "too long" for more than fits, of which nothing is typed. */
export function typeText(text: string): Uint8Array<ArrayBuffer> | "too long" | undefined {
  const bytes = new TextEncoder().encode(text.replaceAll("\r\n", "\n"));
  if (bytes.length === 0) return undefined;
  if (bytes.length > TEXT_BYTES) return "too long";
  const body = record(3 + bytes.length, (view) => {
    view.setUint8(0, 5);
    view.setUint16(1, bytes.length, true);
  });
  body.set(bytes, 3);
  return body;
}

/** One character with modifiers: the computer finds its key on its own keyboard's layout. */
export function shortcut(modifiers: number, character: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(character);
  const body = record(3 + bytes.length, (view) => {
    view.setUint8(0, 6);
    view.setUint8(1, modifiers);
    view.setUint8(2, bytes.length);
  });
  body.set(bytes, 3);
  return body;
}

/** Lets go of every button and key. */
export const letGo = (): Uint8Array<ArrayBuffer> => Uint8Array.of(7);

/** The keys that are no text, by the browser's name of their place (`KeyboardEvent.code`), as USB HID usages. */
export const KEY_USAGES: Readonly<Record<string, number>> = {
  Enter: 0x28,
  Escape: 0x29,
  Backspace: 0x2a,
  Tab: 0x2b,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, 0x3a + index])),
  Home: 0x4a,
  PageUp: 0x4b,
  Delete: 0x4c,
  End: 0x4d,
  PageDown: 0x4e,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
  NumpadEnter: 0x58,
  ControlLeft: 0xe0,
  ShiftLeft: 0xe1,
  AltLeft: 0xe2,
  MetaLeft: 0xe3,
  ControlRight: 0xe4,
  ShiftRight: 0xe5,
  AltRight: 0xe6,
  MetaRight: 0xe7,
};

/** What of a browser's key event the records depend on. */
export type KeyLike = {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly isComposing: boolean;
  /** A shortcut even with Ctrl and Alt together, which could otherwise mean AltGr. */
  readonly isShortcut?: boolean;
};

export function modifiersOf(event: Pick<KeyLike, "shiftKey" | "ctrlKey" | "altKey" | "metaKey">): number {
  return (
    (event.shiftKey ? SHIFT : 0) | (event.ctrlKey ? CTRL : 0) | (event.altKey ? ALT : 0) | (event.metaKey ? CMD : 0)
  );
}

/**
 * A key pressed on a Mac as it is meant on Windows: Command is Control there. The Windows key alone would open the Start
 * menu whenever a Mac's shortcut ended. With Option a Mac writes another character (`¬` for L): the key's own is meant.
 */
export function forWindows(event: KeyLike): KeyLike {
  const letter = event.metaKey && event.altKey ? /^(?:Key|Digit)(.)$/.exec(event.code)?.[1] : undefined;
  return {
    key: event.key === "Meta" ? "Control" : (letter?.toLowerCase() ?? event.key),
    code: event.code.replace("Meta", "Control"),
    shiftKey: event.shiftKey,
    ctrlKey: event.ctrlKey || event.metaKey,
    altKey: event.altKey,
    metaKey: false,
    isComposing: event.isComposing,
    ...(event.metaKey && { isShortcut: true }),
  };
}

/**
 * The record of a key going down or up, with modifiers `held` on the page's own key row added; none for a key that writes
 * something: its text comes with the field's input, where umlauts, dead keys, emoji and phones' keyboards end up right.
 */
export function keyRecord(event: KeyLike, down: boolean, held: number): Uint8Array<ArrayBuffer> | undefined {
  if (event.isComposing || event.key === "Process" || event.key === "Unidentified") return undefined;
  const modifiers = modifiersOf(event) | held;
  const usage = KEY_USAGES[event.code] ?? KEY_USAGES[event.key];
  if (usage !== undefined) return pressKey(usage, down, modifiers);
  const isCharacter = [...event.key].length === 1;
  // With AltGr a browser says Ctrl and Alt: that writes a character (@ on a German keyboard).
  const writes =
    event.isShortcut !== true && (modifiers & CMD) === 0 && ((modifiers & CTRL) === 0 || (modifiers & ALT) !== 0);
  if (!isCharacter || writes || !down) return undefined;
  return shortcut(modifiers, event.key.toLowerCase());
}
