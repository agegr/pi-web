import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { createFrontSession } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./front-session.ts");

/** One browser's Web Locks, shared by its pages; a request is granted and given back a task later. */
function browserLocks() {
  const held = [];
  return {
    held,
    query: async () => ({ held: held.map((name) => ({ name })) }),
    async request(name, _options, run) {
      await new Promise(setImmediate);
      held.push(name);
      try { return await run(); } finally {
        await new Promise(setImmediate);
        held.splice(held.indexOf(name), 1);
      }
    },
  };
}
const settled = async () => { for (let i = 0; i < 4; i++) await new Promise(setImmediate); };

test("the browser's other pages know which session is in front of the person", async () => {
  const locks = browserLocks();
  let front = true;
  const page = createFrontSession(locks, () => front);
  const hidden = createFrontSession(locks, () => false);
  hidden.show("b");
  page.show("a");
  page.update();
  await settled();
  assert.equal(await hidden.isInFront("a"), true);
  assert.equal(await hidden.isInFront("b"), false, "open in a hidden page only");

  page.show("c");
  await settled();
  assert.deepEqual([await hidden.isInFront("a"), await hidden.isInFront("c")], [false, true]);

  front = false;
  page.update();
  await settled();
  assert.equal(await hidden.isInFront("c"), false);
  assert.deepEqual(locks.held, []);
});

test("a page that left the front without an event does not take its own session for seen", async () => {
  const locks = browserLocks();
  let front = true;
  const page = createFrontSession(locks, () => front);
  page.show("a");
  await settled();
  front = false;
  assert.equal(await page.isInFront("a"), false);
});

test("without Web Locks no session counts as seen", async () => {
  const page = createFrontSession(null, () => true);
  page.show("a");
  assert.equal(await page.isInFront("a"), false);
});
