/**
 * Cuts of display text by a budget of UTF-16 units (`String.length`, which the
 * callers budget in) that never split a surrogate pair: a cut through an emoji
 * would show its lone half as U+FFFD. Client-safe.
 */

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * `text.slice(start, end)`, one unit narrower at an end that would split a
 * surrogate pair: the character at the cut is dropped whole, and the result
 * is never longer than the plain slice. A `start` below 0 counts from the
 * text's start, not its end.
 */
export function sliceText(text: string, start: number, end = text.length): string {
  let from = Math.max(0, start);
  let to = Math.min(text.length, end);
  if (from > 0 && from < text.length && isLowSurrogate(text.charCodeAt(from)) && isHighSurrogate(text.charCodeAt(from - 1))) from += 1;
  if (to > 0 && to < text.length && isHighSurrogate(text.charCodeAt(to - 1)) && isLowSurrogate(text.charCodeAt(to))) to -= 1;
  return from < to ? text.slice(from, to) : "";
}

/** `text` at most `max` units long, its last an ellipsis when it was cut. */
export function shortenText(text: string, max: number): string {
  return text.length <= max ? text : `${sliceText(text, 0, max - 1)}…`;
}
