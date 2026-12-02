// #1875: New, a group's "+" and Ctrl+Alt+N start in the project's root, never
// in the open session's worktree, which may have been removed. A root that is
// gone opens the "Select directory" picker instead. Nothing is sent to a model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { showSidebarSessions } from "./sidebar.mjs";

/** Seed before the server starts: a session in a removed `<repo>-worktrees/` worktree. */
export function createMissingCwdNewSessionFixtures({ agentDir, sessionDir, timestamp }) {
  const root = join(realpathSync(agentDir), "new-session-repo");
  const removed = join(realpathSync(agentDir), "new-session-repo-worktrees", "removed");
  const hooks = join(agentDir, "new-session-hooks");
  const gitConfig = join(agentDir, "new-session.gitconfig");
  for (const path of [root, hooks]) mkdirSync(path, { recursive: true });
  writeFileSync(gitConfig, "");
  const git = (...args) => execFileSync("git", [
    "-C", root, "-c", `core.hooksPath=${hooks}`, "-c", "commit.gpgsign=false",
    "-c", "user.name=Pi Web E2E", "-c", "user.email=pi-web-test@example.invalid", ...args,
  ], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitConfig }, timeout: 10_000, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "fixture");
  const id = "e2e-removed-worktree";
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd: removed },
    { type: "message", id: "removed-user", parentId: null, timestamp, message: { role: "user", content: "E2E session in a removed worktree" } },
    { type: "message", id: "removed-answer", parentId: "removed-user", timestamp, message: { role: "assistant", content: "E2E answer before the worktree went" } },
  ];
  writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${id}.jsonl`), entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return { id, root, removed };
}

/** `gone`: the missing-cwd fork fixture, a project whose own folder is gone, and the folder it moved to. */
export async function checkMissingCwdNewSession({ browser, base, artifacts, fixture, gone, api }) {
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
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/agent/new") created.push(request.url());
    });
    const newButton = page.locator(".sidebar-new-button");
    const picker = page.getByRole("dialog", { name: "Select directory" });
    const notFound = page.getByRole("alert").filter({ hasText: "Project folder not found" });
    const showSessions = async () => {
      const show = page.getByRole("button", { name: "Show sidebar", exact: true });
      if (await show.isVisible()) await show.click();
      await showSidebarSessions(page);
    };
    const open = async (id, answer) => {
      await page.goto(`${base}/?session=${id}`, { waitUntil: "domcontentloaded" });
      await page.getByText(answer, { exact: true }).waitFor();
      await showSessions();
    };
    const expectRootComposer = async () => {
      await page.waitForURL((url) => url.searchParams.get("cwd") === fixture.root);
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      // The bar shows the main checkout's branch, with its menu.
      await page.locator(".new-session-context").getByText("main", { exact: true }).waitFor();
      assert.equal(await picker.count(), 0);
      assert.equal(await notFound.count(), 0);
    };
    try {
      // A session in a removed worktree: New starts in the repository's root.
      await open(fixture.id, "E2E answer before the worktree went");
      assert.equal(await newButton.getAttribute("title"), `New session in ${fixture.root}`);
      await newButton.click();
      await expectRootComposer();
      await page.screenshot({ path: join(artifacts, `missing-cwd-new-session-${viewport.width}.png`) });

      // The group's "+" does the same.
      await open(fixture.id, "E2E answer before the worktree went");
      const group = page.locator(`[data-row-key=${JSON.stringify(`group:${fixture.root}`)}]`);
      await group.hover();
      await group.getByRole("button", { name: /^New session in / }).click();
      await expectRootComposer();

      if (!mobile) {
        await open(fixture.id, "E2E answer before the worktree went");
        await page.keyboard.press("Control+Alt+n");
        await expectRootComposer();
      }

      // A project whose own folder is gone: New opens the folder picker.
      await open(gone.id, "E2E answer before the move");
      const sessionUrl = page.url();
      await newButton.click();
      await picker.waitFor();
      await picker.getByRole("button", { name: "Cancel", exact: true }).click();
      await picker.waitFor({ state: "detached" });
      assert.equal(page.url(), sessionUrl, "Cancel leaves the open session alone");
      await page.getByText("E2E answer before the move", { exact: true }).waitFor();

      await showSessions();
      await newButton.click();
      await picker.waitFor();
      // Its first listing would overwrite a path typed before it lands.
      await picker.getByText("Loading directories…").waitFor({ state: "detached" });
      await picker.locator("input").first().fill(gone.moved);
      await picker.getByRole("button", { name: "Select this folder", exact: true }).click();
      await picker.waitFor({ state: "detached" });
      await page.waitForURL((url) => url.searchParams.get("cwd") === gone.moved);
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      assert.equal(await notFound.count(), 0);

      assert.deepEqual(created, [], "no session was created");
      assert.deepEqual((await api("/api/sessions")).sessions.map((session) => session.id).sort(), initialIds);
      assert.deepEqual(errors, [], `Browser errors at width ${viewport.width}`);
      console.log(`PASS: ${viewport.width}px New starts in the project's root, or asks for a folder when that is gone`);
    } catch (error) {
      await page.screenshot({ path: join(artifacts, `missing-cwd-new-session-${viewport.width}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
}
