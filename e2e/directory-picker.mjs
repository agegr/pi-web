// The picker's path field selects what it holds: a typed folder is selected
// with "Select this folder" and no Go first, browsed on the way so the choice is
// the folder's real path, as Go + Select gives. Enter/Go still only browses.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { showSidebarFiles } from "./sidebar.mjs";

/** Two sibling folders with distinct children, outside every session's cwd. */
export function createDirectoryPickerFixtures(agentDir) {
  const root = join(agentDir, "picker");
  const alpha = join(root, "alpha");
  const beta = join(root, "beta");
  for (const path of [join(alpha, "alpha-one"), join(alpha, "alpha-two"), join(beta, "beta-only")]) {
    mkdirSync(path, { recursive: true });
  }
  symlinkSync(alpha, join(root, "alpha-link"), "junction");
  for (let i = 0; i < 32; i++) mkdirSync(join(alpha, `row-${i}`));
  mkdirSync(join(alpha, "z-last", "child"), { recursive: true });
  return {
    root,
    // As the browse route lists them: what Select picks, however it was typed.
    alpha: realpathSync(alpha),
    beta: realpathSync(beta),
    // A `..`, a link and a trailing slash (and on macOS a linked temp dir).
    typedAlpha: [root, "beta", "..", "alpha-link", ""].join(sep),
  };
}

/** Its own context: the refused path's 404 is a console error the main pages count. */
export async function checkDirectoryPicker({ browser, base, fixture }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const errors = [];
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
    });
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    // Dev's StrictMode browses twice on open: the steps below start once both
    // have answered, so the list shows the folder they expect.
    const isBrowse = (request) => new URL(request.url()).pathname === "/api/cwd/browse";
    // One predicate for route and unroute: unroute matches it by identity.
    const browseUrl = (url) => url.pathname === "/api/cwd/browse";
    let browsing = 0;
    const validates = [];
    page.on("request", (request) => {
      if (isBrowse(request)) browsing += 1;
      if (new URL(request.url()).pathname === "/api/cwd/validate") validates.push(request.postData());
    });
    for (const event of ["requestfinished", "requestfailed"]) {
      page.on(event, (request) => { if (isBrowse(request)) browsing -= 1; });
    }
    const nextFrames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // The sidebar's first session list: the page is mounted, so the first click
    // on the project box opens its menu.
    const mounted = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/sessions");
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await mounted;
    const files = page.locator("#session-sidebar-panel-files");
    const project = files.locator(".project-picker-button.is-project").first();
    await showSidebarFiles(page);

    const openPicker = async () => {
      await project.click();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      await menu.getByRole("menuitem", { name: /^(Open another project…|Custom path…)$/ }).click();
      const panel = page.locator(".directory-picker-panel");
      await panel.waitFor({ state: "visible" });
      await panel.getByText("Loading directories…").waitFor({ state: "detached" });
      for (const deadline = Date.now() + 10_000; browsing > 0;) {
        assert.ok(Date.now() < deadline, "the picker's browse requests finish");
        await nextFrames();
      }
      await nextFrames();
      return {
        panel,
        input: panel.locator("input.directory-picker-path").first(),
        entries: panel.locator(".directory-picker-entry"),
        select: panel.getByRole("button", { name: "Select this folder", exact: true }),
        cancel: panel.getByRole("button", { name: "Cancel", exact: true }),
        create: panel.getByRole("button", { name: "New directory", exact: true }),
      };
    };
    const projectIs = (path) => page.waitForFunction(
      (expected) => document.querySelector("#session-sidebar-panel-files .project-picker-button.is-project")?.getAttribute("title") === expected,
      path,
    );

    let picker = await openPicker();
    await picker.input.fill(fixture.typedAlpha);
    assert.equal(await picker.select.isDisabled(), false, "a typed folder needs no Go before Select");
    assert.equal(await picker.create.isDisabled(), true, "New directory still waits for the list to be that folder");
    await picker.select.click();
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    picker = await openPicker();
    await picker.entries.filter({ hasText: "alpha-one" }).first().waitFor();
    assert.equal(await picker.input.inputValue(), fixture.alpha, "reopening lands on the chosen folder");
    const beforeNavigation = validates.length;
    const focused = (name) => page.waitForFunction((expected) => {
      const row = document.activeElement;
      if (!row?.matches(".directory-picker-entry") || row.textContent !== expected) return false;
      const rect = row.getBoundingClientRect();
      const list = row.parentElement.getBoundingClientRect();
      return rect.top >= list.top - 1 && rect.bottom <= list.bottom + 1;
    }, name);
    const fieldFocused = () => page.waitForFunction(() => document.activeElement?.id === "directory-path");
    await picker.input.focus();
    await picker.input.dispatchEvent("keydown", { key: "ArrowDown", isComposing: true });
    await fieldFocused();
    await page.keyboard.press("Shift+ArrowUp");
    await fieldFocused();
    await page.keyboard.press("ArrowDown");
    await focused("alpha-one");
    await page.keyboard.press("ArrowDown");
    await focused("alpha-two");
    await page.keyboard.press("End");
    await focused("z-last");
    await page.keyboard.press("Home");
    await focused("alpha-one");
    await page.keyboard.press("ArrowUp");
    await fieldFocused();
    await page.keyboard.press("ArrowUp");
    await focused("z-last");
    await page.keyboard.press("Enter");
    await focused("child");
    await page.keyboard.press("ArrowLeft");
    await focused("z-last");
    await page.keyboard.press("ArrowRight");
    await focused("child");
    await page.keyboard.press("Enter");
    await fieldFocused();
    assert.equal(await picker.input.inputValue(), join(fixture.alpha, "z-last", "child"));
    assert.equal(await picker.entries.count(), 0);
    assert.equal(validates.length, beforeNavigation, "keyboard browsing never selects a project");
    await projectIs(fixture.alpha);
    await picker.input.fill(join(fixture.root, "missing"));
    await picker.input.press("ArrowDown");
    await fieldFocused();
    await picker.select.click();
    await picker.panel.getByText("Directory does not exist", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.classList.contains("directory-picker-path")),
      true,
      "a refusal puts focus back in the path field",
    );
    await page.keyboard.press("Escape");
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    // Moving to another control while a keyboard browse is pending wins.
    picker = await openPicker();
    await picker.entries.filter({ hasText: "alpha-one" }).waitFor();
    await picker.input.press("ArrowUp");
    await focused("z-last");
    const delayed = Promise.withResolvers();
    const pause = async (route) => { await delayed.promise; await route.continue(); };
    await page.route(browseUrl, pause);
    try {
      await Promise.all([page.waitForRequest(isBrowse), page.keyboard.press("ArrowRight")]);
      await picker.panel.locator('.directory-picker-list[aria-busy="true"]:focus').waitFor();
      await picker.cancel.focus();
    } finally {
      delayed.resolve();
    }
    await picker.entries.filter({ hasText: "child" }).waitFor();
    await page.unroute(browseUrl, pause);
    assert.ok(await picker.cancel.evaluate((el) => document.activeElement === el));
    await page.keyboard.press("Escape");
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    // A clicked row goes with its listing: Escape still closes the picker.
    picker = await openPicker();
    await picker.entries.filter({ hasText: "z-last" }).click();
    await picker.entries.filter({ hasText: "child" }).waitFor();
    await page.locator(".directory-picker-list:focus").waitFor();
    await page.keyboard.press("Escape");
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    // Cancelled while Select still browses: nothing is selected.
    picker = await openPicker();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const holdBrowse = async (route) => { await held; await route.continue(); };
    await page.route(browseUrl, holdBrowse);
    const validateCount = validates.length;
    await picker.input.fill(fixture.beta);
    await picker.select.click();
    await picker.cancel.click();
    await picker.panel.waitFor({ state: "detached" });
    const answered = page.waitForResponse((response) => isBrowse(response.request()));
    release();
    await answered;
    await page.unroute(browseUrl, holdBrowse);
    await nextFrames();
    assert.equal(validates.length, validateCount, "a cancelled Select validates nothing");
    await projectIs(fixture.alpha);

    // Edited while Select still browses: the earlier path is not selected.
    picker = await openPicker();
    let releaseEdited;
    const heldEdited = new Promise((resolve) => { releaseEdited = resolve; });
    const holdEdited = async (route) => { await heldEdited; await route.continue(); };
    await page.route(browseUrl, holdEdited);
    await picker.input.fill(fixture.beta);
    await picker.select.click();
    await picker.input.fill(fixture.root);
    releaseEdited();
    await picker.entries.filter({ hasText: "beta-only" }).first().waitFor();
    await page.unroute(browseUrl, holdEdited);
    await nextFrames();
    assert.equal(validates.length, validateCount, "a Select whose path was edited validates nothing");
    assert.equal(await picker.input.inputValue(), fixture.root);
    await picker.cancel.click();
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    picker = await openPicker();
    await picker.entries.filter({ hasText: "alpha-one" }).first().waitFor();
    await picker.input.fill(fixture.beta);
    await picker.input.press("Enter");
    await picker.entries.filter({ hasText: "beta-only" }).first().waitFor();
    assert.equal(await picker.entries.filter({ hasText: "alpha-one" }).count(), 0, "Enter browses the typed folder");
    assert.equal(await picker.create.isDisabled(), false);
    await page.keyboard.press("Escape");
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    // Typed while the opening listing still loads: its late answer lists the
    // folder but keeps the typed text, and Select picks what was typed.
    const heldOpen = [];
    let releasedOpen = false;
    const holdOpen = async (route) => {
      if (!releasedOpen) await new Promise((resolve) => heldOpen.push(resolve));
      await route.continue();
    };
    await page.route(browseUrl, holdOpen);
    await project.click();
    await page.getByRole("menu").getByRole("menuitem", { name: /^(Open another project…|Custom path…)$/ }).click();
    const panel = page.locator(".directory-picker-panel");
    await panel.waitFor({ state: "visible" });
    for (const deadline = Date.now() + 10_000; heldOpen.length === 0;) {
      assert.ok(Date.now() < deadline, "the picker's opening listing is held");
      await nextFrames();
    }
    const input = panel.locator("input.directory-picker-path").first();
    await input.fill(fixture.beta);
    releasedOpen = true;
    for (const resolve of heldOpen.splice(0)) resolve();
    await panel.getByText("Loading directories…").waitFor({ state: "detached" });
    for (const deadline = Date.now() + 10_000; browsing > 0;) {
      assert.ok(Date.now() < deadline, "the picker's browse requests finish");
      await nextFrames();
    }
    await page.unroute(browseUrl, holdOpen);
    await nextFrames();
    assert.equal(await input.inputValue(), fixture.beta, "a late listing keeps the typed path");
    await panel.getByRole("button", { name: "Select this folder", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    await projectIs(fixture.beta);
    assert.deepEqual(errors, [], "Browser errors in the directory picker check");
    console.log("PASS: directory picker selects a typed path's real folder without Go, keeps it over a late listing, and shows a refused one's error");
  } finally {
    await context.close();
  }
}
