import assert from "node:assert/strict";

// The document is pannable so a pinch-zoomed page can move; the app shell
// still owns the layout. A viewport update, a focus or a simulated keyboard
// must not move the document back to 0.
export async function checkViewportScroll(page, { base, project }) {
  await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
  const editor = page.locator("textarea").first();
  await editor.waitFor({ state: "visible" });
  const state = await page.evaluate(() => ({
    overflow: getComputedStyle(document.documentElement).overflow,
    overscroll: getComputedStyle(document.documentElement).overscrollBehavior,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    width: window.innerWidth,
    height: window.innerHeight,
    sidebarOverscroll: getComputedStyle(document.querySelector(".session-tree-scroll") ?? document.body).overscrollBehaviorY,
  }));
  assert.equal(state.overflow, "visible", "the document permits native panning");
  assert.equal(state.overscroll, "contain", "the document keeps its own overscroll");
  assert.ok(state.scrollWidth <= state.width, "the app has no horizontal document overflow");
  assert.ok(state.scrollHeight <= state.height, "the app has no vertical document overflow");
  assert.equal(state.sidebarOverscroll, "contain", "a pane's edge does not chain to the document");

  try {
    await page.evaluate(() => {
      const fixture = document.createElement("div");
      fixture.id = "e2e-document-overflow";
      fixture.style.cssText = "position:absolute;top:200vh;width:1px;height:1px;pointer-events:none";
      document.body.append(fixture);
      window.scrollTo(0, 100);
      window.visualViewport.dispatchEvent(new Event("resize"));
    });
    assert.equal(await page.evaluate(() => window.scrollY), 100, "fixture made the document scrollable");
    // Wait past the complete settle chain, including the final delayed read.
    await page.waitForTimeout(1700);
    assert.equal(await page.evaluate(() => window.scrollY), 100, "viewport updates preserve ordinary page scrolling");

    // A focus used to reset the page; focusing the composer must leave the pan.
    await page.evaluate(() => document.querySelector("textarea")?.focus({ preventScroll: true }));
    await page.evaluate(() => document.dispatchEvent(new Event("focusin")));
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(() => window.scrollY), 100, "focusing an editor does not reset the page");

    // A simulated keyboard: the shell follows the visual viewport, the page
    // keeps its own position.
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      Object.defineProperty(viewport, "height", { configurable: true, get: () => 400 });
      viewport.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "true");
    assert.equal(await page.evaluate(() => window.scrollY), 100, "the keyboard keeps the page where it is");
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      Object.defineProperty(viewport, "height", { configurable: true, get: () => window.innerHeight });
      viewport.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === undefined);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.scrollY), 100, "closing the keyboard keeps later scrolling");

    // At 100% a pane contains its edge; while zoomed, the edge may chain into
    // the document, which is how a two-finger pan moves the visual viewport.
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      Object.defineProperty(viewport, "scale", { configurable: true, get: () => 2 });
      viewport.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(() => document.documentElement.dataset.zoomed === "true");
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehavior),
      "auto",
      "the zoomed root does not hold the pan back",
    );
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector(".session-tree-scroll") ?? document.body).overscrollBehaviorY),
      "auto",
      "a zoomed pane may chain its edge into the document",
    );
    await page.evaluate(() => {
      const viewport = window.visualViewport;
      Object.defineProperty(viewport, "scale", { configurable: true, get: () => 1 });
      viewport.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(() => document.documentElement.dataset.zoomed === undefined);
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehavior),
      "contain",
      "at 100% the root keeps its overscroll",
    );
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector(".session-tree-scroll") ?? document.body).overscrollBehaviorY),
      "contain",
      "at 100% a pane keeps its overscroll",
    );
  } finally {
    await page.evaluate(() => {
      document.getElementById("e2e-document-overflow")?.remove();
      window.scrollTo(0, 0);
    });
  }
  console.log(`PASS: ${page.viewportSize().width}px native document scroll survives viewport updates`);
}
