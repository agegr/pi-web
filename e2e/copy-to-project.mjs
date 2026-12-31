// The row menu's "Copy to another project…" (#2569): the whole session becomes
// a new one in the chosen folder, the source stays and stays open, and the
// toast opens the copy. Nothing is sent to a model.
import assert from "node:assert/strict";
import { basename, join } from "node:path";

/** `source` is a session whose folder exists, `project` another project of the sidebar, `target` a folder without sessions. */
export async function checkCopyToProject({ browser, base, artifacts, source, sourceCwd, project, target, api, deleteSession }) {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const phone = viewport.width < 640;
    const context = await browser.newContext({ viewport, locale: "en-US", hasTouch: phone });
    const errors = [];
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => errors.push(error.message));
    const copies = [];
    const toast = page.locator(".sidebar-toast");
    const forkAnswer = () => page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/sessions/${source}/fork` && response.request().method() === "POST");
    const openTargets = async () => {
      const row = page.locator(`.session-tree-main[href="?session=${source}"]`).first();
      if (phone && !await row.isVisible()) await page.getByRole("button", { name: /sidebar/i }).first().click();
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: /^Copy to another project…/ }).click();
      const targets = page.getByRole(phone ? "dialog" : "menu", { name: "Copy to another project…" });
      await targets.waitFor();
      return targets;
    };
    try {
      await page.goto(`${base}/?session=${source}`, { waitUntil: "domcontentloaded" });

      // A project of the list: one click copies the session into it.
      let targets = await openTargets();
      assert.equal(await targets.getByRole("menuitemradio", { name: basename(sourceCwd), exact: true }).getAttribute("aria-disabled"), "true", "its own project");
      await page.screenshot({ path: join(artifacts, `copy-to-project-list-${viewport.width}.png`) });
      let answer = forkAnswer();
      await targets.getByRole("menuitemradio", { name: basename(project), exact: true }).click();
      let response = await answer;
      assert.equal(response.status(), 200);
      assert.deepEqual(response.request().postDataJSON(), { cwd: project });
      copies.push([(await response.json()).sessionId, project]);
      await toast.getByText(`Copied to ${basename(project)}`, { exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("session"), source, "the user stays where they were");

      // Another folder: the directory picker, which refuses the session's own.
      targets = await openTargets();
      await targets.getByRole("menuitem", { name: "Other folder…", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Select directory" });
      await picker.waitFor();
      const choose = async (path) => {
        await picker.locator("input").first().fill(path);
        answer = forkAnswer();
        await picker.getByRole("button", { name: "Select this folder", exact: true }).click();
        return answer;
      };
      assert.equal((await choose(sourceCwd)).status(), 409);
      await picker.getByText("This session is already in that project", { exact: true }).waitFor();
      response = await choose(target);
      assert.equal(response.status(), 200);
      const copyId = (await response.json()).sessionId;
      copies.push([copyId, target]);
      await picker.waitFor({ state: "detached" });
      await toast.getByText(`Copied to ${basename(target)}`, { exact: true }).waitFor();
      await page.screenshot({ path: join(artifacts, `copy-to-project-${viewport.width}.png`) });
      await toast.getByRole("button", { name: "Open", exact: true }).click();
      await page.waitForURL((url) => url.searchParams.get("session") === copyId);

      const { sessions } = await api("/api/sessions");
      const cwdOf = (id) => sessions.find((session) => session.id === id)?.cwd;
      for (const [id, cwd] of copies) assert.equal(cwdOf(id), cwd);
      assert.equal(cwdOf(source), sourceCwd, "the source stays");
      assert.deepEqual(errors, []);
      console.log(`PASS: ${viewport.width}px a session is copied to a listed project and to another folder from its row menu`);
    } finally {
      for (const [id] of copies) await deleteSession(id);
      await context.close();
    }
  }
}
