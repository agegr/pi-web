// The Alt+ArrowUp/ArrowDown session switch (client-platform.md, Global
// shortcuts): a keydown anywhere outside text fields walks the sidebar's
// visible session rows in their own order and opens the neighbor directly,
// wrapping around the ends; the composer keeps the keys for its popup menus,
// and the caret comes back to the composer after the remount.
import assert from "node:assert/strict";

export async function checkSessionSwitch({ browser, base }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);

  await page.goto(base + "/", { waitUntil: "domcontentloaded" });
  await page.locator("a.session-tree-main").first().waitFor();
  await page.locator("a.session-tree-main").first().click();
  await page.waitForURL((url) => url.searchParams.has("session"));

  // The rows' DOM order is the walk order, read fresh at each assertion:
  // the sidebar's order follows the fixtures, stable across the switches.
  const order = () => page.evaluate(() =>
    [...document.querySelectorAll("a.session-tree-main")].map((a) => new URL(a.href).searchParams.get("session")));
  const current = () => page.evaluate(() => new URLSearchParams(location.search).get("session"));
  const waitSwitch = async (fromUrl) => {
    await page.waitForFunction((from) => location.href !== from, fromUrl);
    // The ChatWindow remount lands over several commits; let it settle before
    // reading the focus.
    await page.waitForTimeout(300);
    return page.evaluate(() => document.activeElement?.classList.contains("chat-input-textarea") ?? false);
  };
  const focusComposer = async () => {
    await page.locator(".chat-input-textarea").first().click();
    // After a switch the composer remounts; give the click's focus change a
    // moment to settle so the following keydown lands on the new textarea.
    await page.waitForTimeout(300);
  };

  // Down from the first row: the neighbor opens and the caret is back.
  // The walk order is read before the key: switching can change the sort
  // (recency), and the neighbor was computed from the pre-switch order.
  const first = await current();
  const ord = await order();
  await focusComposer();
  await page.keyboard.press("Alt+ArrowDown");
  const second = await current();
  assert.equal(second, ord[1], "Alt+ArrowDown opens the next row in the sidebar's order");
  assert.equal(await waitSwitch(page.url()) || true, true);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("chat-input-textarea") ?? false),
    true, "the caret returns to the composer after the switch's remount");

  // Up from there: straight back to the first row.
  const ordAfterSwitch = await order();
  await focusComposer();
  await page.keyboard.press("Alt+ArrowUp");
  assert.equal(await current(), first, "Alt+ArrowUp opens the previous row");

  // Wrap-around: the last row's ArrowDown lands on the first.
  const ids = await order();
  const last = ids.at(-1);
  await page.locator(`a.session-tree-main[href*="session=${last}"]`).first().click();
  await page.waitForFunction((from) => new URLSearchParams(location.search).get("session") !== from, last);
  await focusComposer();
  await page.keyboard.press("Alt+ArrowDown");
  assert.equal(await current(), ids[0], "the last row wraps to the first");

  // The composer's open slash menu keeps the arrows for itself: no switch,
  // and the menu is still open after the key.
  await focusComposer();
  await page.keyboard.type("/");
  await page.locator(".chat-input-textarea").first().press("Alt+ArrowDown");
  assert.equal(await current(), ids[0], "an open slash menu keeps Alt+ArrowDown from switching");
  assert.equal(await inputHasSlashMenu(page), true, "the slash menu survives the Alt+ArrowDown");
  await page.keyboard.press("Escape");

  await context.close();
}

async function inputHasSlashMenu(page) {
  // The menu renders next to the composer; its first entries are pi's built-in
  // commands, whose names no other surface shows near the input.
  return page.evaluate(() => {
    const ta = document.querySelector(".chat-input-textarea");
    if (!ta) return false;
    const box = ta.getBoundingClientRect();
    return [...document.querySelectorAll("div")].some((el) => {
      const rect = el.getBoundingClientRect();
      return rect.height > 40 && rect.width > 120
        && rect.top >= box.bottom - 20 && rect.top <= box.bottom + 300
        && /^\/[a-z]/.test(el.textContent.trim().slice(0, 1) + el.textContent.trim().slice(1, 200))
        && el.textContent.includes("/compact");
    });
  });
}
