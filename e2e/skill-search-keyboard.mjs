import assert from "node:assert/strict";
import { join } from "node:path";

// Keep the layout viewport intact, as on iOS. Shrinking the browser window
// instead would let 100dvh panels pass while still hiding their last action.
export async function checkSkillSearchKeyboard({ browser, base, project, artifacts }) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, locale: "en-US",
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const results = Array.from({ length: 12 }, (_, i) => ({ package: `demo/tools@design-${i}`, installs: "100", url: "" }));
    await page.route("**/api/skills/search", (route) => route.fulfill({ json: { results } }));
    let installed;
    await page.route("**/api/skills/install", (route) => {
      installed = route.request().postDataJSON().package;
      return route.fulfill({ json: { success: true } });
    });
    await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
    await page.locator(".chat-input-textarea").waitFor();
    const show = page.getByRole("button", { name: "Show sidebar", exact: true });
    if (await show.isVisible()) await show.click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    await settings.getByRole("button", { name: "Skills", exact: true }).click();
    await settings.getByRole("button", { name: "Add skill", exact: true }).click();
    const input = settings.locator(".skill-search input");
    await input.fill("design");
    await input.press("Enter");
    const list = settings.locator(".skill-search-results");
    const last = list.getByRole("button").last();
    await last.waitFor();
    for (const [height, offsetTop] of [[317, 0], [272, 35], [667, 0], [317, 0]]) {
      await page.evaluate(({ height, offsetTop }) => {
        Object.defineProperties(visualViewport, {
          height: { configurable: true, value: height }, offsetTop: { configurable: true, value: offsetTop },
        });
        visualViewport.dispatchEvent(new Event("resize"));
      }, { height, offsetTop });
      await page.waitForFunction(() => {
        const box = document.querySelector(".settings-dialog-backdrop").getBoundingClientRect();
        return box.top === visualViewport.offsetTop && box.height === visualViewport.height;
      });
      const before = await input.boundingBox();
      await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      assert.equal((await input.boundingBox()).y, before.y, "only results move vertically");
      const row = await last.boundingBox();
      assert.ok(before.y >= offsetTop && row.y >= before.y + before.height && row.y + row.height <= height + offsetTop);
      assert.equal(await settings.locator(".skill-search .config-save-target").isVisible(), height === 667);
    }
    await last.tap();
    await list.getByRole("button", { name: /Installed/ }).waitFor();
    assert.equal(installed, results.at(-1).package);
    if (artifacts) await page.screenshot({ path: join(artifacts, "skill-search-keyboard.png") });
    console.log("PASS: mobile skill search keeps the query and final action above the keyboard");
  } finally {
    await context.close();
  }
}
