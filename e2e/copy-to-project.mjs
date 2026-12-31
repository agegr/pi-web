// The row menu's "Copy to another project…" (#2569): the whole session becomes
// a new one in the chosen folder, the source stays and stays open, and the
// toast opens the copy. Nothing is sent to a model.
import assert from "node:assert/strict";
import { basename, join } from "node:path";

/** `source` is a session whose folder exists, `target` another folder. */
export async function checkCopyToProject({ browser, base, artifacts, source, sourceCwd, target, api, deleteSession }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const errors = [];
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (error) => errors.push(error.message));
  let copyId = null;
  try {
    await page.goto(`${base}/?session=${source}`, { waitUntil: "domcontentloaded" });
    const sourceRow = page.locator(`.session-tree-main[href="?session=${source}"]`).first();
    await sourceRow.click({ button: "right" });
    await page.getByRole("menu", { name: "Session actions" }).getByRole("menuitem", { name: /^Copy to another project…/ }).click();
    const picker = page.getByRole("dialog", { name: "Select directory" });
    await picker.waitFor();
    const choose = async (path) => {
      await picker.locator("input").first().fill(path);
      const answer = page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/sessions/${source}/fork` && response.request().method() === "POST");
      await picker.getByRole("button", { name: "Select this folder", exact: true }).click();
      return answer;
    };

    assert.equal((await choose(sourceCwd)).status(), 409);
    await picker.getByText("This session is already in that project", { exact: true }).waitFor();
    await page.screenshot({ path: join(artifacts, "copy-to-project-same.png") });

    const response = await choose(target);
    assert.equal(response.status(), 200);
    copyId = (await response.json()).sessionId;
    await picker.waitFor({ state: "detached" });
    const toast = page.locator(".sidebar-toast");
    await toast.getByText(`Copied to ${basename(target)}`, { exact: true }).waitFor();
    // Its project is listed, folded as any group that was not opened yet.
    await page.locator(".session-sidebar").getByRole("button", { name: basename(target) }).first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("session"), source, "the user stays where they were");
    await page.screenshot({ path: join(artifacts, "copy-to-project.png") });

    await toast.getByRole("button", { name: "Open", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("session") === copyId);
    await page.locator(`.session-tree-main[href="?session=${copyId}"]`).first().waitFor();
    const { sessions } = await api("/api/sessions");
    assert.equal(sessions.find((session) => session.id === copyId)?.cwd, target);
    assert.equal(sessions.find((session) => session.id === source)?.cwd, sourceCwd, "the source stays");
    assert.deepEqual(errors, []);
    console.log("PASS: a session is copied to another project from its row menu; the source stays open");
  } finally {
    if (copyId) await deleteSession(copyId);
    await context.close();
  }
}
