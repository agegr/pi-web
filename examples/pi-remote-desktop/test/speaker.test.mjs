// What the card plays of the sound that comes, block by block, without a browser.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

let Speaker;
globalThis.AudioWorkletProcessor = class { port = {}; };
globalThis.registerProcessor = (_name, made) => { Speaker = made; };
await createJiti(import.meta.url).import("../web/speaker.ts");

const MS = 48;
/** A speaker, and how many of the next `ms` it was heard. */
function speaker() {
  const made = new Speaker();
  let last;
  return {
    /** `ms` of sound, each sample `value`. */
    hear: (ms, value = 1) => { for (let at = 0; at < ms; at += 20) made.port.onmessage({ data: [0, 1].map(() => new Float32Array(20 * MS).fill(value)) }); },
    say: (word) => made.port.onmessage({ data: word }),
    plays: (ms) => {
      let heard = 0;
      for (let block = 0; block < (ms * MS) / 128; block++) {
        const output = [new Float32Array(128), new Float32Array(128)];
        assert.equal(made.process([], [output]), true, "it goes on for the next sound");
        assert.deepEqual(output[0], output[1]);
        heard += output[0].filter((sample) => sample !== 0).length;
        last = output[0];
      }
      return Math.round(heard / MS);
    },
    last: () => last,
  };
}
const near = (value, wanted, why) => assert.ok(Math.abs(value - wanted) <= 4, `${why}: ${value} ms, not ${wanted}`);

test("it waits for a little of the sound, then plays all of it", () => {
  const { hear, plays } = speaker();
  hear(80);
  assert.equal(plays(50), 0);
  hear(40);
  near(plays(200), 120, "played");
});

test("after a network that was late it waits for more", () => {
  const { hear, plays } = speaker();
  hear(100);
  near(plays(200), 100, "before it ran dry");
  hear(140);
  assert.equal(plays(50), 0, "100 ms were not enough");
  hear(20);
  near(plays(50), 50, "with 160 ms");
});

test("the end before a pause plays, and the pause is no lateness", () => {
  const { hear, say, plays } = speaker();
  hear(100);
  plays(50);
  say("quiet");
  near(plays(200), 50, "the rest");
  hear(40);
  say("quiet");
  near(plays(100), 40, "less than it waits for");
  hear(100);
  near(plays(50), 50, "no longer a wait than before");
});

test("what comes late all at once is left out, down to the newest", () => {
  const { hear, plays, last } = speaker();
  hear(2000, 0.25);
  hear(100, 0.5);
  near(plays(10), 10, "plays");
  assert.ok(plays(600) < 320, "the old is not all played");
  hear(400, 0.75);
  plays(100);
  assert.equal(last()[64], 0.75);
});

test("nothing is heard of a picture that is gone", () => {
  const { hear, say, plays } = speaker();
  hear(200);
  near(plays(50), 50, "plays");
  say("forget");
  assert.equal(plays(100), 0);
});
