import assert from "node:assert/strict";

/**
 * A long open block folds from the middle of it: its button stays on screen, and
 * folding leaves it where it was clicked (#2248). `button` belongs to an open
 * `block` (its closest ancestor by that selector) taller than the transcript,
 * inside open Process details; `what` names it in the output.
 */
export async function checkFoldsFromAnywhere(page, button, { block, what }) {
  const read = () => button.evaluate((element) => {
    const container = element.closest(".scrollbar-subtle");
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + Math.min(rect.width, 14) / 2, rect.y + rect.height / 2);
    return {
      top: Math.round(rect.top - container.getBoundingClientRect().top),
      reachable: element.contains(hit),
    };
  });
  await button.evaluate((element, selector) => {
    const container = element.closest(".scrollbar-subtle");
    const box = element.closest(selector);
    if (box.offsetHeight < container.clientHeight + 200) throw new Error("The block must be taller than the transcript");
    container.scrollTop += box.getBoundingClientRect().top - container.getBoundingClientRect().top + 200;
  }, block);
  // On a phone a notice (this session's model is gone) covers the top for a few seconds.
  const deadline = Date.now() + 15_000;
  while (!(await read()).reachable && Date.now() < deadline) await page.waitForTimeout(200);
  const open = await read();
  assert.ok(open.top >= 24 && open.top < 40, `The button of ${what} must stick under the Process details header, got ${open.top}px`);
  assert.ok(open.reachable, `Nothing may cover the stuck button of ${what}`);
  await button.click();
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  const folded = await read();
  assert.ok(Math.abs(folded.top - open.top) <= 1, `Folding ${what} moved its button from ${open.top}px to ${folded.top}px`);
  console.log(`PASS: ${what} folds from the middle of it, in place`);
}
