import assert from "node:assert/strict";

// The document is pannable so a pinch-zoomed page can move; the app shell
// still owns the layout. A viewport update, a focus or a simulated keyboard
// must not move the document back to 0.
export async function checkViewportScroll(page, { base, project }) {
  const cdp = await page.context().newCDPSession(page);
  const size = page.viewportSize();
  // A real touch drag, in CSS pixels of the layout viewport.
  const touchDrag = async (from, to) => {
    const steps = 14;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
    for (let step = 1; step <= steps; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }],
      });
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };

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

    // One real touch drag is the control for everything below: with the
    // fixture's document range it scrolls the document, so a gesture that
    // moves nothing later cannot pass as "the pan is blocked".
    await page.evaluate(() => window.scrollTo(0, 100));
    await touchDrag(
      { x: size.width / 2, y: size.height * 0.6 },
      { x: size.width / 2, y: size.height * 0.3 },
    );
    await page.waitForTimeout(400);
    assert.ok(await page.evaluate(() => window.scrollY) > 100, "a synthesized touch drag scrolls the document");

    // Set page scale directly; this does not synthesize a native pinch. The
    // fixture goes, so only the visual viewport can move. At 100% the root
    // and panes contain their edges; while zoomed they may chain into the
    // document. The same single-contact touch drag must now pan the viewport.
    await page.evaluate(() => {
      document.getElementById("e2e-document-overflow")?.remove();
      delete window.visualViewport.height;
      window.scrollTo(0, 0);
    });
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await page.waitForFunction(() => document.documentElement.dataset.zoomed === "true");
    const zoom = await page.evaluate(() => ({
      scale: window.visualViewport.scale,
      rootOverscroll: getComputedStyle(document.documentElement).overscrollBehavior,
      paneOverscroll: getComputedStyle(document.querySelector(".session-tree-scroll") ?? document.body).overscrollBehaviorY,
      offsetTop: Math.round(window.visualViewport.offsetTop),
      offsetLeft: Math.round(window.visualViewport.offsetLeft),
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    }));
    assert.ok(zoom.scale > 1.5, "the emulated page scale is applied");
    assert.equal(zoom.rootOverscroll, "auto", "the zoomed root does not hold the pan back");
    assert.equal(zoom.paneOverscroll, "auto", "a zoomed pane may chain its edge into the document");
    await touchDrag(
      { x: size.width / 2, y: size.height * 0.75 },
      { x: size.width / 2, y: size.height * 0.45 },
    );
    await page.waitForTimeout(400);
    const pannedDown = await page.evaluate(() => Math.round(window.visualViewport.offsetTop));
    assert.ok(pannedDown > zoom.offsetTop + 20, "a touch drag pans the zoomed visual viewport vertically");
    await touchDrag(
      { x: size.width * 0.85, y: size.height * 0.4 },
      { x: size.width * 0.2, y: size.height * 0.4 },
    );
    await page.waitForTimeout(400);
    assert.ok(
      await page.evaluate(() => Math.round(window.visualViewport.offsetLeft)) > zoom.offsetLeft + 20,
      "a touch drag pans the zoomed visual viewport sideways too",
    );
    const panned = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
    }));
    assert.ok(panned.scrollWidth <= zoom.scrollWidth, "panning does not widen the document");
    assert.ok(panned.scrollHeight <= zoom.scrollHeight, "panning does not lengthen the document");

    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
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
    assert.ok(await page.evaluate(() => window.scrollY) <= 1, "the document has no scroll range at 100%");
  } finally {
    await page.evaluate(() => {
      document.getElementById("e2e-document-overflow")?.remove();
      window.scrollTo(0, 0);
    });
  }
  console.log(`PASS: ${size.width}px document scroll and touch panning at an emulated page scale survive viewport updates`);
}
