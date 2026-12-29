import assert from "node:assert/strict";
import { join } from "node:path";

// Synthetic catalog in a fresh composer: nothing is selected or prompted.
export async function checkModelSelector(page, { base, project, artifacts }) {
  const mobile = page.viewportSize().width <= 640;
  const models = Array.from({ length: 40 }, (_, i) => ({ provider: "e2e", id: `model-${i}`, name: `Model ${i}` }));
  const modelRoute = /\/api\/models(?:\?|$)/;
  const body = (modelList, isScoped = false) => ({
    models: Object.fromEntries(modelList.map((m) => [`${m.provider}:${m.id}`, m.name])),
    modelList, defaultModel: { provider: "e2e", modelId: "model-0" }, defaultThinkingLevel: "medium",
    savedDefaultThinkingLevel: null, thinkingLevels: {}, thinkingLevelMaps: {}, thinkingLevelPins: {}, isScoped,
  });
  await page.route(modelRoute, (route) => route.fulfill({ json: body(models) }));
  const trigger = page.locator(".model-selector.is-toolbar > button");
  const filter = page.getByRole("textbox", { name: "Filter models…", exact: true });
  // A simulated keyboard: the visual viewport shrinks (and may pan) while the
  // layout viewport, and with it fixed coordinates, keeps its full height.
  const setViewport = (next, notify = true) => page.evaluate(({ next, notify }) => {
    const viewport = window.visualViewport;
    for (const [key, value] of Object.entries(next)) Object.defineProperty(viewport, key, { configurable: true, get: () => value });
    if (notify) viewport.dispatchEvent(new Event("resize"));
  }, { next, notify });
  const assertVisibleAndFocused = async () => {
    await page.waitForFunction((checkWidth) => {
      const panel = document.querySelector('[role="listbox"]');
      const input = panel?.querySelector("input");
      if (!input?.getClientRects().length || document.activeElement !== input || input !== window.__modelFilter) return false;
      const p = panel.getBoundingClientRect();
      const v = window.visualViewport;
      // A phone panel spans the visible width; a zoomed page may pan past the
      // layout viewport, and a panel placed at its left edge would half show.
      const inWidth = !checkWidth || (p.left >= v.offsetLeft - 0.5 && p.right <= v.offsetLeft + v.width + 0.5);
      return inWidth && p.top >= v.offsetTop && p.bottom <= v.offsetTop + v.height;
    }, mobile, { timeout: 5000 });
    assert.equal(await filter.inputValue(), "Model 1");
  };

  try {
    await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
    await trigger.filter({ hasText: "Model 0" }).waitFor();
    await trigger.click();
    await filter.click();
    await filter.fill("Model 1");
    await filter.evaluate((input) => { window.__modelFilter = input; });
    await assertVisibleAndFocused();
    if (mobile) {
      // The keyboard hides the controls row, but not while its picker is open (#1271).
      await setViewport({ height: 450 });
      await page.waitForFunction(() => document.documentElement.dataset.keyboardOpen === "true");
      await assertVisibleAndFocused();
      await setViewport({ height: 340, offsetTop: 70 });
      await assertVisibleAndFocused();
      // WebKit/IME can settle a new height without a viewport event.
      await setViewport({ height: 280, offsetTop: 0 }, false);
      await filter.dispatchEvent("compositionupdate", { data: "x" });
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--app-viewport-height") === "280px");
      await assertVisibleAndFocused();
      // A pinch zoom (or iOS focusing a small field) pans the visual viewport
      // sideways too; the panel follows the visible part.
      await setViewport({ width: 300, offsetLeft: 90 });
      await assertVisibleAndFocused();
      await setViewport({ width: 390, offsetLeft: 0 });
      if (artifacts) await page.screenshot({ path: join(artifacts, "model-selector-keyboard-390.png") });
    }
    await page.keyboard.press("Escape");
    await page.getByRole("listbox").waitFor({ state: "detached" });
    console.log(`PASS: ${page.viewportSize().width}px model picker filter stays visible${mobile ? " above the keyboard" : ""}`);

    // A provider's heading folds its models (#2407): kept across a reload, not while filtering,
    // and never over the current model.
    await page.unroute(modelRoute);
    const twoProviders = [...models.slice(0, 6), ...Array.from({ length: 6 }, (_, i) => ({ provider: "other", id: `x-${i}`, name: `Other ${i}` }))];
    await page.route(modelRoute, (route) => route.fulfill({ json: body(twoProviders) }));
    const heading = (name) => page.getByRole("listbox").getByRole("button", { name, exact: true });
    const rows = () => page.getByRole("option").count();
    const openPicker = async () => {
      await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
      await trigger.filter({ hasText: "Model 0" }).waitFor();
      await trigger.click();
      await heading("e2e").waitFor();
    };
    await openPicker();
    assert.equal(await rows(), 12);
    // Folding leaves the clicked heading under the pointer, though the panel opens upward.
    const fold = async (name) => {
      const button = await heading(name).elementHandle();
      await button.scrollIntoViewIfNeeded();
      const before = (await button.boundingBox()).y;
      await button.click();
      await page.waitForFunction((node) => node.getAttribute("aria-expanded") === "false", button);
      assert.ok(Math.abs((await button.boundingBox()).y - before) <= 1, `${name} stays in place`);
    };
    // The opening motion moves the panel.
    await page.waitForTimeout(400);
    await fold("other");
    await fold("e2e");
    assert.equal(await heading("other 6").getAttribute("aria-expanded"), "false");
    assert.equal(await rows(), 0);
    await filter.fill("other 3");
    assert.equal(await rows(), 1);
    await filter.fill("");
    assert.equal(await rows(), 0);
    await openPicker();
    assert.equal(await rows(), 6);
    assert.equal(await heading("e2e").getAttribute("aria-expanded"), "true");
    // The opening motion's first frame is transparent.
    if (artifacts) await page.waitForTimeout(400);
    if (artifacts) await page.screenshot({ path: join(artifacts, `model-selector-folded-${page.viewportSize().width}.png`) });
    await heading("other 6").click();
    assert.equal(await rows(), 12);
    await page.evaluate(() => localStorage.removeItem("pi-web:model-selector-folded"));
    console.log(`PASS: ${page.viewportSize().width}px model picker folds a provider`);

    // An active enabledModels scope: pi's /model "scoped | all" row, the full list fetched on demand,
    // no default star outside the scope.
    await page.unroute(modelRoute);
    const allRequests = [];
    await page.route(modelRoute, (route) => {
      const all = new URL(route.request().url()).searchParams.get("scope") === "all";
      if (all) allRequests.push(route.request().url());
      route.fulfill({ json: all ? body([...models.slice(0, 2), { provider: "other", id: "x-1", name: "Other X" }]) : body(models.slice(0, 2), true) });
    });
    await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
    await trigger.filter({ hasText: "Model 0" }).waitFor();
    await trigger.click();
    const scopeButton = (name) => page.getByRole("listbox").getByRole("button", { name, exact: true });
    const other = page.getByRole("option", { name: "Other X" });
    assert.equal(await scopeButton("scoped").getAttribute("aria-pressed"), "true");
    assert.equal(await other.count(), 0);
    assert.equal(allRequests.length, 0, "the full list loads only on switching to all");
    if (mobile) await scopeButton("all").click();
    else await filter.press("Tab");
    await other.waitFor();
    assert.equal(await scopeButton("all").getAttribute("aria-pressed"), "true");
    assert.equal(allRequests.length, 1);
    const saveStar = (name) => page.getByRole("option", { name }).locator("..").getByRole("button", { name: "Use and save as default for new chats" });
    assert.equal(await saveStar("Model 1").count(), 1);
    assert.equal(await saveStar("Other X").count(), 0);
    if (!mobile) {
      await filter.press("Tab");
      await other.waitFor({ state: "detached" });
      await filter.press("Tab");
    }
    await other.click();
    await trigger.filter({ hasText: "Other X" }).waitFor();
    console.log(`PASS: ${page.viewportSize().width}px model picker switches to all models outside enabledModels`);
  } finally {
    await page.evaluate(() => {
      for (const key of ["height", "offsetTop", "width", "offsetLeft"]) delete window.visualViewport[key];
      window.visualViewport.dispatchEvent(new Event("resize"));
    }).catch(() => {});
    await page.unroute(modelRoute);
  }
}
