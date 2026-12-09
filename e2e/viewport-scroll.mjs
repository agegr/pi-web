import assert from "node:assert/strict";

// 100% keeps the root's document scroll lock, as before pinch-zoom support.
// Only a zoomed-in page releases it (`html[data-zoomed]`), because a root
// overflow lock can hold a visual-viewport pan back (Safari). This check
// emulates the page scale and synthesizes touch drags; it does not perform a
// native pinch, and Chromium pans a zoomed page even under the lock, so the
// Safari pan it protects still needs a real device.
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
  const readRoot = () => page.evaluate(() => ({
    overflow: getComputedStyle(document.documentElement).overflow,
    overscroll: getComputedStyle(document.documentElement).overscrollBehavior,
    zoomed: document.documentElement.dataset.zoomed,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    width: window.innerWidth,
    height: window.innerHeight,
    scrollY: window.scrollY,
  }));
  const addDocumentOverflow = () => page.evaluate(() => {
    if (document.getElementById("e2e-document-overflow")) return;
    const fixture = document.createElement("div");
    fixture.id = "e2e-document-overflow";
    fixture.style.cssText = "position:absolute;top:200vh;width:1px;height:1px;pointer-events:none";
    document.body.append(fixture);
  });
  const removeDocumentOverflow = () => page.evaluate(() => {
    document.getElementById("e2e-document-overflow")?.remove();
    window.scrollTo(0, 0);
  });

  await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
  const editor = page.locator("textarea").first();
  await editor.waitFor({ state: "visible" });

  // 100%: the root keeps the lock, and the app has no document range of its own.
  let state = await readRoot();
  assert.equal(state.overflow, "hidden", "100% keeps the document's scroll lock");
  assert.equal(state.overscroll, "none", "100% keeps the root's overscroll");
  assert.equal(state.zoomed, undefined, "100% is not a released page");
  assert.ok(state.scrollWidth <= state.width, "the app has no horizontal document overflow");
  assert.ok(state.scrollHeight <= state.height, "the app has no vertical document overflow");

  // One real touch drag is the control for every pan check below: it must move
  // something, or a drag that pans nothing could pass as a blocked pan. At
  // 100% the page cannot move, so the control drags a scratch scroller instead.
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.id = "e2e-touch-control";
    box.style.cssText = "position:fixed;left:20%;top:20%;width:60%;height:200px;overflow:auto;z-index:9999;background:transparent";
    box.innerHTML = '<div style="height:1200px"></div>';
    document.body.append(box);
  });
  const control = await page.evaluate(() => {
    const rect = document.getElementById("e2e-touch-control").getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + 80 };
  });
  await touchDrag({ x: control.x, y: control.y }, { x: control.x, y: control.y - 120 });
  await page.waitForTimeout(400);
  assert.ok(
    await page.evaluate(() => document.getElementById("e2e-touch-control").scrollTop) > 0,
    "a synthesized touch drag scrolls at 100%",
  );
  await page.evaluate(() => document.getElementById("e2e-touch-control")?.remove());

  // A test-only overflow would give the document a scroll range. The 100% root
  // lock keeps a gesture out of it, and the hook still puts an unzoomed
  // programmatic shift back (WebKit can leave one after the keyboard), so the
  // page ends where it started.
  await addDocumentOverflow();
  await page.evaluate(() => window.scrollTo(0, 100));
  assert.equal(await page.evaluate(() => window.scrollY), 100, "the fixture makes the document scrollable, as WebKit's own shift does");
  // A viewport update (keyboard, toolbar, resize) puts an unzoomed shift back.
  await page.evaluate(() => window.visualViewport.dispatchEvent(new Event("resize")));
  await page.waitForTimeout(1700);
  assert.equal(await page.evaluate(() => window.scrollY), 0, "an unzoomed page shift is put back");
  await page.evaluate(() => window.visualViewport.dispatchEvent(new Event("resize")));
  await page.waitForTimeout(1700);
  assert.equal(await page.evaluate(() => window.scrollY), 0, "a settled viewport update keeps the 100% page at 0");
  await page.evaluate(() => document.querySelector("textarea")?.focus({ preventScroll: true }));
  await page.evaluate(() => document.dispatchEvent(new Event("focusin")));
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(() => window.scrollY), 0, "focus keeps the 100% page at 0");

  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport, "height", { configurable: true, get: () => 400 });
    window.visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "true");
  assert.equal(await page.evaluate(() => window.scrollY), 0, "the keyboard keeps the 100% page at 0");
  await page.evaluate(() => {
    delete window.visualViewport.height;
    window.visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === undefined);
  await page.waitForTimeout(400);

  // Zoom: the root releases its lock, so the visual viewport can pan. The page
  // scale is set directly; this does not synthesize a native pinch.
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await page.waitForFunction(() => document.documentElement.dataset.zoomed === "true");
  assert.ok(await page.evaluate(() => window.visualViewport.scale) > 1.5, "the emulated page scale is applied");
  state = await readRoot();
  assert.equal(state.overflow, "visible", "a zoomed page is not held by the root overflow");
  assert.equal(state.overscroll, "auto", "a zoomed page's edge may chain");

  // Now the document fixture is scrollable, and a zoomed page keeps that
  // scroll: the hook resets an unzoomed page only.
  await page.evaluate(() => window.scrollTo(0, 100));
  assert.equal(await page.evaluate(() => window.scrollY), 100, "the released page scrolls");
  await page.evaluate(() => window.visualViewport.dispatchEvent(new Event("resize")));
  await page.waitForTimeout(1700);
  assert.equal(await page.evaluate(() => window.scrollY), 100, "a zoomed page is never reset");
  // Without the fixture only the visual viewport can move. At 100% the panes'
  // boundaries are contained by the root lock; while zoomed nothing holds them,
  // so the same touch drag reaches the document and pans the viewport.
  await removeDocumentOverflow();
  const before = await page.evaluate(() => ({
    top: Math.round(window.visualViewport.offsetTop),
    left: Math.round(window.visualViewport.offsetLeft),
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
  }));
  await touchDrag(
    { x: size.width / 2, y: size.height * 0.6 },
    { x: size.width / 2, y: size.height * 0.3 },
  );
  await page.waitForTimeout(400);
  assert.ok(
    await page.evaluate(() => Math.round(window.visualViewport.offsetTop)) > before.top + 20,
    "a touch drag pans the zoomed visual viewport vertically",
  );
  await touchDrag(
    { x: size.width * 0.85, y: size.height * 0.4 },
    { x: size.width * 0.2, y: size.height * 0.4 },
  );
  await page.waitForTimeout(400);
  assert.ok(
    await page.evaluate(() => Math.round(window.visualViewport.offsetLeft)) > before.left + 20,
    "a touch drag pans the zoomed visual viewport sideways too",
  );
  const panned = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
  }));
  assert.ok(panned.width <= before.width, "panning does not widen the document");
  assert.ok(panned.height <= before.height, "panning does not lengthen the document");

  // Back at 100% the release is gone: the lock returns, and a programmatic
  // shift is put back again.
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await page.waitForFunction(() => document.documentElement.dataset.zoomed === undefined);
  state = await readRoot();
  assert.equal(state.overflow, "hidden", "100% takes the root lock back");
  assert.equal(state.overscroll, "none", "100% takes the root's overscroll back");
  assert.ok(state.scrollY <= 1, "the document has no scroll range at 100%");
  await addDocumentOverflow();
  await page.evaluate(() => window.scrollTo(0, 100));
  await page.evaluate(() => window.visualViewport.dispatchEvent(new Event("resize")));
  await page.waitForTimeout(1700);
  assert.equal(await page.evaluate(() => window.scrollY), 0, "the returned 100% page puts a shift back");
  await touchDrag(
    { x: size.width / 2, y: size.height * 0.6 },
    { x: size.width / 2, y: size.height * 0.3 },
  );
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.scrollY), 0, "a drag at 100% does not move the locked document");
  await removeDocumentOverflow();

  console.log(`PASS: ${size.width}px root lock at 100%, release and touch panning at an emulated page scale, lock back at 100%`);
}
