import assert from "node:assert/strict";

/**
 * The preview opens at the turn being read when the pointer enters the rail below
 * its last node (#2244). The window is tall enough that the loaded turns leave room
 * there, and still too short for the preview to list them all.
 */
export async function checkMinimapPreviewOpensAtReadingTurn(page, { url, lastAnswer }) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: viewport.width, height: 1000 });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByText(lastAnswer, { exact: true }).waitFor();
  const nodes = page.locator("[data-minimap-node-index]");
  await nodes.first().waitFor();
  const last = await nodes.last().boundingBox();
  const lock = await page.locator("[data-minimap-lock]").boundingBox();
  assert.ok(last && lock);
  const x = last.x + last.width / 2;
  // Below the last node's own half gap, above the lock button.
  const y = lock.y - 8;
  assert.ok(y > last.y + last.height, "The rail must have room below its last node");
  await page.mouse.move(x, y);
  const preview = page.locator("[data-minimap-preview-box]");
  await preview.waitFor();
  const readingIndex = await page.locator("[data-minimap-node-active]").getAttribute("data-minimap-node-index");
  assert.ok(Number(readingIndex) > 0, "A session opens at its end, not at its first turn");
  const located = preview.locator("[data-located]");
  await located.waitFor();
  const state = await preview.evaluate((box) => {
    const turn = box.querySelector("[data-located]");
    const boxRect = box.getBoundingClientRect();
    const turnRect = turn.getBoundingClientRect();
    return {
      overflows: box.scrollHeight > box.clientHeight,
      index: turn.dataset.turnIndex,
      inView: turnRect.top >= boxRect.top - 1 && turnRect.bottom <= boxRect.bottom + 1,
    };
  });
  assert.deepEqual(state, { overflows: true, index: readingIndex, inView: true });

  // Moving the highlight must not remount an unchanged answer's Markdown.
  // Keep a handle, not a locator: a locator would find its replacement too.
  const answer = await preview.getByText(lastAnswer, { exact: true }).elementHandle();
  assert.ok(answer);
  try {
    const first = await nodes.first().boundingBox();
    assert.ok(first);
    await page.mouse.move(x, first.y + first.height / 2);
    await preview.locator('[data-located][data-turn-index="0"]').waitFor();
    assert.ok(await answer.evaluate((element) => element.isConnected), "Moving the highlight replaced the answer");

    await page.mouse.move(0, 0);
    await preview.waitFor({ state: "detached" });
    assert.ok(await answer.evaluate((element) => element.isConnected && !element.getClientRects().length));
    await page.mouse.move(x, y);
    await preview.locator(`[data-located][data-turn-index="${readingIndex}"]`).waitFor();
    assert.ok(await answer.evaluate((element) => element.getClientRects().length > 0), "Reopening replaced the answer");
  } finally {
    await answer.dispose();
  }

  await page.mouse.move(0, 0);
  await preview.waitFor({ state: "detached" });
  await page.setViewportSize(viewport);
  console.log("PASS: the minimap preview opens at the turn being read and keeps unchanged answers mounted");
}
