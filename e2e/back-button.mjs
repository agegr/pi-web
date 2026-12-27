// Issue #2228: Android's Back in a browser that has CloseWatcher and never
// sends Back to it (Opera). Playwright's goBack() is that Back: it goes over
// the history and asks no CloseWatcher.
import assert from "node:assert/strict";
import { join } from "node:path";

const OPERA_ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36 OPR/92.0.0.0";

export async function checkBackButton({ browser, base, artifacts, a, b }) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, locale: "en-US", hasTouch: true, isMobile: true, userAgent: OPERA_ANDROID,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const drawer = page.locator(".sidebar-container.sidebar-open");
    const files = page.locator("#file-panel.right-panel-open");
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    const shown = (id) => page.locator(`[data-entry-id="${id}"]:not([data-message-role])`);
    const openDrawer = async () => {
      await page.getByRole("button", { name: "Show sidebar", exact: true }).tap();
      await drawer.waitFor();
    };
    // Steps over an entry end a task later than the click that caused them.
    const settled = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
    const back = async () => {
      await settled();
      await page.goBack();
      await settled();
    };
    const expectSession = (id, message) =>
      assert.equal(new URL(page.url()).searchParams.get("session"), id, message);

    await page.goto("about:blank");
    await page.goto(`${base}/?session=${a.id}`, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "nextjs-portal { display: none }" });
    await shown(a.entry).waitFor();

    await page.getByRole("button", { name: "Show file panel", exact: true }).tap();
    await files.waitFor();
    await back();
    await files.waitFor({ state: "detached" });
    expectSession(a.id, "Back closed the file panel only");
    await page.goForward();
    await settled();
    assert.equal(await files.count(), 0, "Forward opens nothing");
    expectSession(a.id);

    // One layer per Back: the row's menu sheet, then the drawer under it.
    await openDrawer();
    await page.locator(`[data-row-key="session:group:${b.id}"]`).getByRole("button", { name: /^(Session|More) actions$/ }).tap();
    await page.getByRole("menu").waitFor();
    await back();
    await page.getByRole("menu").waitFor({ state: "detached" });
    assert.equal(await drawer.count(), 1, "the drawer stays under its sheet");
    await back();
    assert.equal(await drawer.count(), 0, "the next Back closes the drawer");

    // Settings' own levels, then Settings, then the drawer it opened over.
    await openDrawer();
    await drawer.getByRole("button", { name: "Settings", exact: true }).tap();
    const section = settings.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "General" });
    await section.tap();
    await section.waitFor({ state: "hidden" });
    await back();
    await section.waitFor();
    await back();
    await settings.waitFor({ state: "detached" });
    // The same again, closed from inside a section.
    if (await drawer.count() === 0) await openDrawer();
    await drawer.getByRole("button", { name: "Settings", exact: true }).tap();
    await section.tap();
    await section.waitFor({ state: "hidden" });
    await settings.getByRole("button", { name: "Close", exact: true }).tap();
    await settings.waitFor({ state: "detached" });
    if (await drawer.count() === 1) {
      await back();
      assert.equal(await drawer.count(), 0, "Back reaches the drawer after Settings");
    }

    // The session changes while the drawer is open: its address must stay.
    await openDrawer();
    await page.locator(`[data-row-key="session:group:${b.id}"] a.session-tree-main`).tap();
    await shown(b.entry).waitFor();
    await settled();
    expectSession(b.id, "closing the drawer keeps the picked session's address");
    await page.reload({ waitUntil: "domcontentloaded" });
    await shown(b.entry).waitFor();

    // A native dialog has a CloseWatcher of its own, which gets no Back here.
    await page.getByRole("button", { name: "Open diagram viewer", exact: true }).tap();
    const viewer = page.getByRole("dialog", { name: "Mermaid diagram viewer", exact: true });
    await viewer.waitFor();
    await back();
    assert.equal(await viewer.count(), 0, "Back closes the diagram viewer");
    expectSession(b.id);

    await page.goBack();
    assert.equal(page.url(), "about:blank", "with nothing open, Back leaves the page");
    assert.deepEqual(errors, [], "Browser errors in the Back button check");
  } catch (error) {
    await page.screenshot({ path: join(artifacts, "back-button-failure.png") }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
  console.log("PASS: Back closes a phone's layers one by one without a CloseWatcher, and keeps the address");
}
