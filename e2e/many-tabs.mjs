import assert from "node:assert/strict";

const TABS = 8;

/**
 * More tabs than a browser opens connections to one host (six over HTTP/1.1, for all its tabs):
 * each still hears its session, and a request of the first is still answered. Every visible
 * tab holds its session's event stream, and headless Chromium shows them all.
 */
export async function checkManyTabs({ browser, base, session }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: "en-US" });
  await context.addInitScript(() => {
    const parse = JSON.parse;
    JSON.parse = function (text, reviver) {
      if (typeof text === "string" && text.startsWith('{"type":"connected"')) window.__streamConnected = true;
      return parse.call(this, text, reviver);
    };
  });
  try {
    const pages = [];
    for (let index = 0; index < TABS; index++) {
      const page = await context.newPage();
      pages.push(page);
      await page.goto(`${base}/?session=${session.id}`, { timeout: 30_000 });
      await page.getByText(session.text, { exact: true }).first().waitFor();
      await page.waitForFunction(() => window.__streamConnected, undefined, { timeout: 15_000 });
    }
    const status = await pages[0].evaluate(async () => (
      (await fetch("/api/agent/running", { cache: "no-store", signal: AbortSignal.timeout(5_000) })).status
    ));
    assert.equal(status, 200);
    console.log(`PASS: ${TABS} tabs on one browser connection all hear their session`);
  } finally {
    await context.close();
  }
}
