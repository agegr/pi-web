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
  const filter = page.getByRole("combobox", { name: "Filter models…", exact: true });
  // A simulated keyboard: the visual viewport shrinks (and may pan) while the
  // layout viewport, and with it fixed coordinates, keeps its full height.
  const setViewport = (next, notify = true) => page.evaluate(({ next, notify }) => {
    const viewport = window.visualViewport;
    for (const [key, value] of Object.entries(next)) Object.defineProperty(viewport, key, { configurable: true, get: () => value });
    if (notify) viewport.dispatchEvent(new Event("resize"));
  }, { next, notify });
  const assertVisibleAndFocused = async () => {
    await page.waitForFunction((checkWidth) => {
      const panel = document.querySelector(".model-selector-panel");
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

    // The keys of pi's /model: one highlighted row that the arrows move (wrapping), Enter picks.
    const highlighted = (from = filter) => from.evaluate((node) => {
      const row = document.getElementById(node.getAttribute("aria-activedescendant") ?? "");
      return row?.textContent ?? null;
    });
    const listScroll = () => page.getByRole("listbox").evaluate((list) => list.scrollTop);
    if (!mobile) {
      await trigger.click();
      assert.equal(await filter.getAttribute("role"), "combobox");
      assert.equal(await highlighted(), "Model 0", "starts on the current model");
      await filter.fill("model 3");
      assert.equal(await highlighted(), "Model 3", "a filter starts on its first match");
      // An IME's keys are its own: a composing Escape leaves the picker and its filter.
      // Safari reports a composing key as keyCode 229 without isComposing.
      await filter.evaluate((input) => {
        const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
        Object.defineProperty(event, "keyCode", { get: () => 229 });
        input.dispatchEvent(event);
      });
      assert.equal(await filter.inputValue(), "model 3");
      await filter.fill("model");
      assert.equal(await highlighted(), "Model 0");
      await filter.press("ArrowUp");
      assert.equal(await highlighted(), "Model 39", "ArrowUp wraps to the last row");
      // Scrolled into view inside the list, the page left where it was.
      assert.ok(await listScroll() > 0);
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      await page.waitForFunction(() => {
        const row = document.getElementById(document.activeElement?.getAttribute("aria-activedescendant") ?? "");
        const list = row?.closest('[role="listbox"]');
        if (!row || !list) return false;
        const r = row.getBoundingClientRect(), l = list.getBoundingClientRect();
        return r.top >= l.top - 0.5 && r.bottom <= l.bottom + 0.5;
      });
      // Painted like a hovered row, apart from the current model's.
      const background = (name) => page.getByRole("option", { name, exact: true }).evaluate((row) => getComputedStyle(row.parentElement).backgroundColor);
      const hover = await page.evaluate(() => {
        const probe = document.body.appendChild(Object.assign(document.createElement("div"), { style: "background: var(--bg-hover)" }));
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      });
      assert.equal(await background("Model 39"), hover);
      assert.notEqual(await background("Model 38"), hover);
      await filter.press("ArrowDown");
      assert.equal(await highlighted(), "Model 0", "ArrowDown wraps to the first row");
      assert.equal(await listScroll(), 0);
      // Scrolled away with the wheel, a filter whose first match is still the same row shows it again:
      // Enter picks that row.
      await filter.fill("m");
      await page.getByRole("listbox").evaluate((list) => { list.scrollTop = list.scrollHeight; });
      assert.ok(await listScroll() > 0);
      await filter.press("End");
      await filter.press("o");
      assert.equal(await highlighted(), "Model 0");
      assert.equal(await listScroll(), 0, "a filter brings its first match into view");
      await filter.fill("model");
      await filter.press("ArrowDown");
      // The pointer moving over a row takes the highlight; the arrows go on from there.
      const box = await page.getByRole("option", { name: "Model 5", exact: true }).boundingBox();
      await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 3 });
      assert.equal(await highlighted(), "Model 5");
      await filter.press("ArrowDown");
      assert.equal(await highlighted(), "Model 6");
      await filter.press("Enter");
      await page.getByRole("listbox").waitFor({ state: "detached" });
      await trigger.filter({ hasText: "Model 6" }).waitFor();
      // isComposing, as other browsers report it; then a real Escape closes.
      await trigger.click();
      await filter.fill("model 1");
      await filter.evaluate((input) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true })));
      assert.equal(await filter.inputValue(), "model 1");
      await filter.press("Escape");
      await page.getByRole("listbox").waitFor({ state: "detached" });
      console.log(`PASS: ${page.viewportSize().width}px model picker moves and picks with the keyboard`);

      // Without a filter field (8 models or fewer) the trigger keeps the focus and the same keys.
      await page.unroute(modelRoute);
      await page.route(modelRoute, (route) => route.fulfill({ json: body(models.slice(0, 5)) }));
      await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
      await trigger.filter({ hasText: "Model 0" }).waitFor();
      await trigger.click();
      assert.equal(await filter.count(), 0);
      await page.getByRole("listbox").waitFor();
      await page.keyboard.press("ArrowUp");
      assert.equal(await page.getByRole("option", { name: "Model 4", exact: true }).evaluate((row) => getComputedStyle(row.parentElement).backgroundColor), hover);
      await page.keyboard.press("Enter");
      await page.getByRole("listbox").waitFor({ state: "detached" });
      await trigger.filter({ hasText: "Model 4" }).waitFor();
      console.log(`PASS: ${page.viewportSize().width}px model picker keys work from the trigger without a filter`);
    }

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
    if (!mobile) {
      // The arrows pass over a folded provider's models.
      await filter.focus();
      await filter.press("ArrowUp");
      assert.equal(await highlighted(), "Model 5");
      await filter.press("ArrowDown");
      assert.equal(await highlighted(), "Model 0");
    }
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

    if (!mobile) {
      // Folded providers leave their headings above the first option the arrows can reach.
      const folded = Array.from({ length: 24 }, (_, i) => `earlier-${i}`);
      const earlier = folded.map((provider) => ({ provider, id: "one", name: "One" }));
      await page.unroute(modelRoute);
      await page.route(modelRoute, (route) => route.fulfill({ json: body([...earlier, ...models]) }));
      await page.evaluate((ids) => localStorage.setItem("pi-web:model-selector-folded", JSON.stringify(ids)), folded);
      await openPicker();
      await filter.press("ArrowDown");
      assert.equal(await highlighted(), "Model 1");
      await filter.press("ArrowUp");
      assert.equal(await highlighted(), "Model 0");
      assert.ok(await filter.evaluate((input) => {
        const row = document.getElementById(input.getAttribute("aria-activedescendant"));
        const list = row.closest('[role="listbox"]').getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        return rect.top >= list.top - 0.5 && rect.bottom <= list.bottom + 0.5;
      }), "the first option stays in view below the folded headings");
      await page.evaluate(() => localStorage.removeItem("pi-web:model-selector-folded"));
    }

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
    const scopeButton = (name) => page.locator(".model-selector-panel").getByRole("button", { name, exact: true });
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
