import assert from "node:assert/strict";

/**
 * With the "Open process details in the side panel" preference on, a finished
 * turn's folded line opens its rows in the right panel's Steps tab instead of
 * expanding in the transcript; closing it and turning the preference off restore
 * the inline fold.
 */
export async function checkProcessSteps(page, base, sessionId) {
  const key = "pi-web:process-details-placement";
  const openRich = async () => {
    await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
    await page.getByText("E2E final answer", { exact: true }).waitFor();
  };
  try {
    await openRich();
    await page.evaluate((storageKey) => localStorage.setItem(storageKey, "panel"), key);
    await openRich();

    const processDetails = page.locator(".chat-transcript [data-process-details] button");
    assert.equal(await processDetails.getAttribute("aria-expanded"), "false");
    assert.equal(await processDetails.getAttribute("title"), "Open process details in the side panel");
    const chat = page.locator(".chat-transcript");
    assert.equal(await chat.getByText("echo E2E tool output", { exact: true }).count(), 0, "the chat holds no step rows while folded");

    await processDetails.hover();
    assert.equal(await processDetails.evaluate((b) => getComputedStyle(b).backgroundColor), "rgba(0, 0, 0, 0)");
    await processDetails.click();
    const pane = page.locator("[data-steps-pane]");
    await pane.waitFor();
    assert.equal(await page.getByRole("tab", { name: "Steps", selected: true }).count(), 1);
    assert.equal(await processDetails.getAttribute("aria-expanded"), "true");
    // When the panel covers the chat, its tab's close button below is the way back.
    if (page.viewportSize().width >= 960) {
      await processDetails.click();
      await pane.waitFor({ state: "hidden" });
      assert.equal(await processDetails.getAttribute("aria-expanded"), "false");
      await processDetails.click();
      await pane.waitFor();
    }
    const header = pane.locator("[data-steps-header]");
    assert.match(await header.innerText(), /Turn 1 · Render \*\*E2E markdown\*\*/);
    assert.match(await header.innerText(), /2 messages · 1 tool call/);
    assert.equal(await pane.getByRole("button", { name: /^Thinking/ }).count(), 3);
    await pane.getByRole("button", { name: /bash.*echo E2E tool output/ }).click();
    await pane.getByText("E2E tool output", { exact: true }).waitFor();
    assert.equal(await chat.getByText("E2E tool output", { exact: true }).count(), 0, "step output stays out of the chat");

    await page.getByRole("tab", { name: "Steps" }).getByRole("button").click();
    await pane.waitFor({ state: "detached" });
    assert.equal(await processDetails.getAttribute("aria-expanded"), "false");
    await processDetails.click();
    await pane.waitFor();

    await page.evaluate((storageKey) => localStorage.setItem(storageKey, "inline"), key);
    await openRich();
    await processDetails.click();
    await page.getByText("echo E2E tool output", { exact: true }).waitFor();
    assert.equal(await page.locator("[data-steps-pane]").count(), 0, "inline mode draws no steps pane");
    console.log("PASS: process details open in the side panel's steps tab");
  } finally {
    await page.evaluate((storageKey) => localStorage.removeItem(storageKey), key).catch(() => {});
  }
}
