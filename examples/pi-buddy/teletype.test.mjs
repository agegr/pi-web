import assert from "node:assert/strict";
import test from "node:test";
import { teletype } from "./src/teletype.js";

test("only a hand striking a key advances the prompt, even across a pause", () => {
  const feed = teletype();
  const start = feed(0, 0).lines.at(-1);
  assert.equal(feed(0.1, 1.56).lines.at(-1), start);
  const first = feed(0.12, 1.59).lines.at(-1);
  assert.equal(first.length, start.length + 1);
  assert.equal(feed(0.2, 3.2).lines.at(-1), first);
  assert.equal(feed(0.3, 4.72).lines.at(-1).length, first.length + 1);
  const paused = [...feed(0.34, 5).lines];
  feed(0.4, undefined);
  assert.deepEqual(feed(12, 60 * Math.PI).lines, paused);
  assert.equal(feed(12.1, 60 * Math.PI + 1.6).lines.at(-1).length, first.length + 2);
});

test("a reply scrolls the old rows off the glass before the next prompt", () => {
  const feed = teletype();
  let before = [...feed(0, 0).lines];
  for (let i = 1; i < 20; i++) {
    const t = i * 0.2;
    const keys = i * Math.PI;
    const { lines, offset } = feed(t, keys);
    if (offset) {
      assert.equal(offset, 1);
      assert.deepEqual(lines.slice(0, -1), before.slice(1));
      assert.match(lines.at(-1), /^> /);
      const halfway = feed(t + 0.065, keys).offset;
      assert.ok(halfway > 0 && halfway < 1);
      assert.equal(feed(t + 0.15, keys).offset, 0);
      return;
    }
    before = [...lines];
  }
  assert.fail("Expected the first command to produce a reply");
});

test("ten minutes at tool speed keep a bounded screen and distinct commands", () => {
  const feed = teletype();
  const commands = new Set();
  const recent = [];
  for (let i = 0; i < 600 * 30; i++) {
    const t = i / 30;
    const { lines, offset } = feed(t, 23 * t);
    assert.equal(lines.length, 6);
    assert.ok(lines.at(-1).length <= 18);
    if (offset === 1 && lines.at(-2).startsWith("$ ")) {
      const command = lines.at(-2);
      assert.ok(!commands.has(command), command);
      commands.add(command);
      const verb = command.split(" ")[1];
      assert.ok(!recent.includes(verb), verb);
      recent.push(verb);
      if (recent.length > 6) recent.shift();
    }
  }
  assert.ok(commands.size > 300);
});
