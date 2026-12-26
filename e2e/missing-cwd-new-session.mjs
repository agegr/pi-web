// #1875: a new session never starts in a folder the sidebar knows is gone.
// A removed `<repo>-worktrees/` worktree's chat starts in the repository at
// once (#1880). A gone folder whose repository can't be traced (here a
// removed plain project folder) opens "Select directory" from New, the
// project's "+" and Ctrl+Alt+N: Cancel changes nothing, a chosen folder gets
// the new session. Nothing is sent to a model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { showSidebarSessions } from "./sidebar.mjs";

function writeSession(sessionDir, timestamp, id, cwd, prompt, answer) {
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd },
    { type: "message", id: `${id}-user`, parentId: null, timestamp, message: { role: "user", content: prompt } },
    { type: "message", id: `${id}-answer`, parentId: `${id}-user`, timestamp, message: { role: "assistant", content: answer } },
  ];
  writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${id}.jsonl`), entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

/**
 * Seed before the server starts: a session in a plain project folder that is
 * then removed, one in a removed `<repo>-worktrees/` worktree, and an
 * existing folder to choose in the picker.
 */
export function createMissingCwdNewSessionFixtures({ agentDir, sessionDir, timestamp }) {
  const base = realpathSync(agentDir);
  const plain = join(base, "removed-plain-project");
  const chosen = join(base, "chosen for new session");
  const repo = join(base, "new-session-repo");
  const worktree = join(base, "new-session-repo-worktrees", "removed");
  const hooks = join(base, "new-session-hooks");
  const gitConfig = join(base, "new-session.gitconfig");
  for (const path of [plain, chosen, repo, hooks]) mkdirSync(path, { recursive: true });
  writeFileSync(gitConfig, "");
  const git = (...args) => execFileSync("git", [
    "-C", repo, "-c", `core.hooksPath=${hooks}`, "-c", "commit.gpgsign=false",
    "-c", "user.name=Pi Web E2E", "-c", "user.email=pi-web-test@example.invalid", ...args,
  ], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitConfig }, timeout: 10_000, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "fixture");
  git("worktree", "add", "-q", "-b", "removed", worktree);
  const plainId = "e2e-removed-plain-project";
  const worktreeId = "e2e-removed-worktree";
  writeSession(sessionDir, timestamp, plainId, plain, "E2E session in a removed project", "E2E answer before the project went");
  writeSession(sessionDir, timestamp, worktreeId, worktree, "E2E session in a removed worktree", "E2E answer before the worktree went");
  rmSync(plain, { recursive: true });
  git("worktree", "remove", worktree);
  return {
    plain: { id: plainId, cwd: plain, answer: "E2E answer before the project went" },
    worktree: { id: worktreeId, cwd: worktree, root: repo, answer: "E2E answer before the worktree went" },
    chosen,
    ids: [plainId, worktreeId],
  };
}

export async function checkMissingCwdNewSession({ browser, base, artifacts, fixture, api }) {
  const initialIds = (await api("/api/sessions")).sessions.map((session) => session.id).sort();
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const mobile = viewport.width < 500;
    const context = await browser.newContext({ viewport, locale: "en-US", hasTouch: mobile, isMobile: mobile });
    const errors = [];
    const created = [];
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
    });
    // Dev's StrictMode browses twice on open: type once both have answered,
    // so the list shows the folder the steps expect.
    const isBrowse = (request) => new URL(request.url()).pathname === "/api/cwd/browse";
    let browsing = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/agent/new") created.push(request.url());
      if (isBrowse(request)) browsing += 1;
    });
    for (const event of ["requestfinished", "requestfailed"]) {
      page.on(event, (request) => { if (isBrowse(request)) browsing -= 1; });
    }
    // A phone's drawer is closed from the page's first render: one closed only
    // after it could still be open, unseen, when the chat shows.
    if (mobile) {
      await page.addInitScript(() => {
        window.__sidebarFirstOpen = null;
        const observer = new MutationObserver(() => {
          const sidebar = document.getElementById("session-sidebar");
          if (!sidebar) return;
          window.__sidebarFirstOpen = sidebar.classList.contains("sidebar-open");
          observer.disconnect();
        });
        observer.observe(document, { childList: true, subtree: true });
      });
    }
    const nextFrames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const newButton = page.locator(".sidebar-new-button");
    const picker = page.getByRole("dialog", { name: "Select directory" });
    const selectedHref = () => page.evaluate(() =>
      document.querySelector("#session-sidebar-panel-sessions .session-tree-main[aria-current='true']")?.getAttribute("href") ?? null);
    const showSessions = async () => {
      const show = page.getByRole("button", { name: "Show sidebar", exact: true });
      if (await show.isVisible()) await show.click();
      await showSidebarSessions(page);
    };
    // The sidebar learns that a folder is gone from its worktree listing.
    const open = async (session) => {
      const listing = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === "/api/worktrees" && url.searchParams.get("cwd") === session.cwd;
      }, { timeout: 90_000 });
      await Promise.all([
        listing,
        page.goto(`${base}/?session=${session.id}`, { waitUntil: "domcontentloaded" })
          .then(() => page.getByText(session.answer, { exact: true }).waitFor()),
      ]);
      if (mobile) assert.equal(await page.evaluate(() => window.__sidebarFirstOpen), false, "a phone's drawer starts closed");
      await showSessions();
    };
    const group = (root) => page.locator(`[data-row-key=${JSON.stringify(`group:${root}`)}]`);
    const groupNew = async (root) => {
      await group(root).hover();
      const button = group(root).getByRole("button", { name: /^New session in / });
      await button.click();
      return button;
    };
    const pickerSettled = async () => {
      await picker.waitFor();
      await picker.getByText("Loading directories…").waitFor({ state: "detached" });
      for (const deadline = Date.now() + 10_000; browsing > 0;) {
        assert.ok(Date.now() < deadline, "the picker's browse requests finish");
        await nextFrames();
      }
      await nextFrames();
    };
    const focused = (locator) => locator.evaluate((element) => element === document.activeElement);
    // Cancel (its button, or Escape): the dialog goes, the session stays
    // selected, and focus goes back to `opener` (on a desktop: a phone's
    // sidebar may close over it).
    const cancelKeeps = async (session, opener, { key = false } = {}) => {
      const url = page.url();
      await pickerSettled();
      if (key) await page.keyboard.press("Escape");
      else await picker.getByRole("button", { name: "Cancel", exact: true }).click();
      await picker.waitFor({ state: "detached" });
      assert.equal(page.url(), url, "Cancel leaves the open session alone");
      await page.getByText(session.answer, { exact: true }).waitFor();
      assert.equal(await selectedHref(), `?session=${session.id}`);
      if (!mobile && opener) {
        await page.waitForFunction(() => document.activeElement !== document.body);
        assert.ok(await focused(opener), "focus goes back to the control that opened the picker");
      }
      assert.equal(await page.locator(".new-session-hero").count(), 0);
    };
    try {
      // A removed worktree whose repository is known: New starts there at once.
      await open(fixture.worktree);
      assert.equal(await newButton.getAttribute("title"), `New session in ${fixture.worktree.root} (Ctrl+Alt+N)`);
      await newButton.click();
      await page.waitForURL((url) => url.searchParams.get("cwd") === fixture.worktree.root);
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      assert.equal(await picker.count(), 0);

      // A removed plain project folder: New asks for a folder instead.
      await open(fixture.plain);
      assert.equal(await selectedHref(), `?session=${fixture.plain.id}`);
      assert.equal(await newButton.getAttribute("title"), `${fixture.plain.cwd} no longer exists. Choose a folder for a new session`);
      assert.equal(await newButton.isEnabled(), true);
      await newButton.click();
      await picker.waitFor();
      await page.screenshot({ path: join(artifacts, `missing-cwd-new-session-${viewport.width}.png`) });
      await cancelKeeps(fixture.plain, newButton);

      // The project's "+" in its group header does the same. Once the
      // pointer has left the group its "+" is hidden, so a click's Cancel
      // gives focus to the group's toggle, as the group's menu does.
      await showSessions();
      await groupNew(fixture.plain.cwd);
      await cancelKeeps(fixture.plain, mobile ? null : group(fixture.plain.cwd).locator("button.session-tree-group-toggle"));

      if (!mobile) {
        // Ctrl+Alt+N from the composer: focus comes back to it.
        const input = page.locator(".chat-input-textarea");
        await input.focus();
        await page.keyboard.press("Control+Alt+n");
        await cancelKeeps(fixture.plain, input);
      }

      // Another project's "+" starts in that project's root at once.
      await showSessions();
      await groupNew(fixture.worktree.root);
      await page.waitForURL((url) => url.searchParams.get("cwd") === fixture.worktree.root);
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      assert.equal(await picker.count(), 0);

      // A chosen folder gets the new session, in that folder's project.
      await open(fixture.plain);
      await newButton.click();
      await pickerSettled();
      await picker.locator("input").first().fill(fixture.chosen);
      await picker.getByRole("button", { name: "Select this folder", exact: true }).click();
      await picker.waitFor({ state: "detached" });
      await page.waitForURL((url) => url.searchParams.get("cwd") === fixture.chosen);
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      await page.locator(".new-session-context").getByText("chosen for new session").first().waitFor();
      assert.equal(await page.getByRole("alert").filter({ hasText: "Project folder not found" }).count(), 0);
      // A folder that exists: New starts there at once.
      await showSessions();
      assert.equal(await newButton.getAttribute("title"), `New session in ${fixture.chosen} (Ctrl+Alt+N)`);
      await newButton.click();
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      await nextFrames();
      assert.equal(await picker.count(), 0);
      assert.equal(new URL(page.url()).searchParams.get("cwd"), fixture.chosen);

      assert.deepEqual(created, [], "no session was created");
      assert.deepEqual((await api("/api/sessions")).sessions.map((session) => session.id).sort(), initialIds);
      assert.deepEqual(errors, [], `Browser errors at width ${viewport.width}`);
      console.log(`PASS: ${viewport.width}px a new session asks for a folder when its folder is gone and no repository is known`);
    } catch (error) {
      await page.screenshot({ path: join(artifacts, `missing-cwd-new-session-${viewport.width}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
}
