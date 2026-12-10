import assert from "node:assert/strict";
import test from "node:test";
import { shortenText, sliceText } from "./text-cut.ts";

const EMOJI = "\u{1F600}";
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test("a start cut through an emoji drops it whole, and one between emoji keeps it", () => {
  assert.equal(sliceText(`ab${EMOJI}c`, 0, 3), "ab");
  assert.equal(sliceText(`ab${EMOJI}c`, 0, 4), `ab${EMOJI}`);
  assert.equal(sliceText("abc", 0, 10), "abc");
  assert.equal(sliceText(EMOJI, 0, 1), "");
});

test("a window narrows at whichever end would split a pair, never past the plain slice", () => {
  const text = EMOJI.repeat(10);
  for (let start = 0; start <= text.length; start++) {
    for (let end = start; end <= text.length; end++) {
      const cut = sliceText(text, start, end);
      assert.doesNotMatch(cut, LONE, `${start}..${end}`);
      assert.ok(cut.length <= end - start);
      assert.ok(text.slice(start, end).includes(cut));
    }
  }
  assert.equal(sliceText(`a${EMOJI}b`, 2), "b");
  assert.equal(sliceText(`a${EMOJI}b`, -5, 2), "a");
});

test("a shortened text fits its budget with the ellipsis, the emoji at the cut left out whole", () => {
  assert.equal(shortenText("short", 10), "short");
  assert.equal(shortenText(`abc${EMOJI}def`, 5), "abc…");
  assert.equal(shortenText(`ab${EMOJI}def`, 5), `ab${EMOJI}…`);
  for (let max = 1; max <= 12; max++) {
    const cut = shortenText(EMOJI.repeat(10), max);
    assert.doesNotMatch(cut, LONE, String(max));
    assert.ok(cut.length <= max);
  }
});
