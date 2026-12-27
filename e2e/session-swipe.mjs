import assert from "node:assert/strict";

export async function checkSessionSwipe({ browser, base, session }) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "en-US" });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    const drawer = page.locator("#session-sidebar.sidebar-open");
    await page.goto(`${base}/?session=${session}`, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "nextjs-portal { display: none }" });
    const answer = page.getByText("Active branch answer", { exact: true }).first();
    await answer.waitFor();
    await page.getByRole("button", { name: "Show sidebar", exact: true }).tap();
    await drawer.locator("#session-sidebar-tab-files").tap();
    await page.touchscreen.tap(380, 400);
    await drawer.waitFor({ state: "detached" });
    await page.locator(".sidebar-settled").waitFor({ state: "attached" });

    const y = await answer.evaluate((el) => Math.round(el.getBoundingClientRect().top + 10));
    const swipe = async (x, dx, dy) => {
      await touch("touchStart", { x, y });
      await touch("touchMove", { x: x + dx / 2, y: y + dy / 2 });
      await touch("touchMove", { x: x + dx, y: y + dy });
      await touch("touchEnd");
      await page.evaluate(() => new Promise(requestAnimationFrame));
    };
    for (const [x, dx, dy] of [[8, 120, 0], [110, 28, 0], [110, 90, 120], [200, -120, 0]]) {
      await swipe(x, dx, dy);
      assert.equal(await drawer.count(), 0, `unexpected open from ${x} moving ${dx}, ${dy}`);
    }
    await swipe(110, 120, 4);
    await drawer.locator('#session-sidebar-tab-sessions[aria-selected="true"]').waitFor();
    assert.equal(new URL(page.url()).searchParams.get("session"), session);
  } finally {
    await context.close();
  }
  console.log("PASS: a right swipe in the phone transcript opens Sessions even after Files");
}
