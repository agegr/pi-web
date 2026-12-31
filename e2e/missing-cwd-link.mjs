// A project folder that was renamed (#2569): the "Project folder not found"
// banner links the old path to the new folder, and the project's sessions go on
// under their own ids. Nothing is sent to a model.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Seed before the server starts: two sessions of a renamed folder, and the folder under its new name. */
export function createMissingCwdLinkFixtures({ agentDir, sessionDir, timestamp }) {
  const gone = join(realpathSync(agentDir), "before-rename");
  const moved = join(realpathSync(agentDir), "after-rename");
  mkdirSync(moved);
  writeFileSync(join(moved, "in-the-new-folder.txt"), "here\n");
  const sessions = ["e2e-linked-one", "e2e-linked-two"].map((id, index) => {
    const path = join(sessionDir, `2026-08-21T00-00-0${index}-000Z_${id}.jsonl`);
    const entries = [
      { type: "session", version: 3, id, timestamp, cwd: gone },
      { type: "message", id: `${id}-user`, parentId: null, timestamp, message: { role: "user", content: `E2E question ${id}` } },
      { type: "message", id: `${id}-answer`, parentId: `${id}-user`, timestamp, message: { role: "assistant", content: `E2E answer ${id}` } },
    ];
    writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    return { id, path };
  });
  return { gone, moved, sessions, ids: sessions.map(({ id }) => id) };
}

export async function checkMissingCwdLink({ browser, base, artifacts, fixture }) {
  const [first, second] = fixture.sessions;
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, locale: "en-US" });
    const errors = [];
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
    });
    try {
      const before = readFileSync(first.path, "utf8");
      await page.goto(`${base}/?session=${first.id}`, { waitUntil: "domcontentloaded" });
      await page.getByText(`E2E answer ${first.id}`, { exact: true }).waitFor();
      const banner = page.getByRole("alert").filter({ hasText: "Project folder not found" });
      await banner.waitFor();
      const input = page.locator(".chat-input-textarea");
      await input.fill("E2E draft kept through the link");
      await page.screenshot({ path: join(artifacts, `missing-cwd-link-${viewport.width}.png`) });
      // Scrolled out of the banner's height, its buttons would be there but unseen.
      assert.ok(await banner.evaluate((element) => element.scrollHeight <= element.clientHeight), "the whole banner shows, buttons included");

      await banner.getByRole("button", { name: "Link to new location…", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Select directory" });
      await picker.waitFor();
      await picker.locator("input").first().fill(fixture.moved);
      const linked = page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/sessions/${first.id}/moved-folder` && response.request().method() === "POST");
      await picker.getByRole("button", { name: "Select this folder", exact: true }).click();
      assert.equal((await linked).status(), 200);
      assert.equal(realpathSync(fixture.gone), fixture.moved);

      await picker.waitFor({ state: "detached" });
      await banner.waitFor({ state: "detached" });
      await page.getByText(`E2E answer ${first.id}`, { exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("session"), first.id, "the session keeps its id");
      await page.waitForFunction(() => document.querySelector(".chat-input-textarea")?.value === "E2E draft kept through the link");
      if (viewport.width > 640) await page.getByText("in-the-new-folder.txt", { exact: true }).waitFor();
      await page.screenshot({ path: join(artifacts, `missing-cwd-linked-${viewport.width}.png`) });
      // pi may append its start entries when the session opens in the linked folder.
      assert.ok(readFileSync(first.path, "utf8").startsWith(before), "the session file is not rewritten");

      const models = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/models");
      await page.goto(`${base}/?session=${second.id}`, { waitUntil: "domcontentloaded" });
      await page.getByText(`E2E answer ${second.id}`, { exact: true }).waitFor();
      assert.equal((await models).status(), 200);
      assert.equal(await banner.count(), 0, "the project's other session is back too");
      assert.deepEqual(errors, [], `Browser errors at width ${viewport.width}`);
      console.log(`PASS: ${viewport.width}px a renamed project's sessions go on after its old path is linked to the new folder`);
    } finally {
      await context.close();
      // The link itself, never the folder behind it: the next width starts over.
      if (existsSync(fixture.gone)) unlinkSync(fixture.gone);
    }
  }
}
