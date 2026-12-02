// #1886: the sidebar marks a project or a worktree whose folder no longer
// exists, without a click: a folder removed in a shell while the page is open
// is struck through within a few seconds, and the mark goes when it comes back.
// A missing project has no "+" and no "Open in new tab", and the folder menu
// above a fresh composer leaves it out.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Seed before the server starts: a repository with two worktrees and a plain folder, a session in each. */
export function createMissingFolderMarksFixtures({ agentDir, sessionDir, timestamp }) {
  const base = realpathSync(agentDir);
  const repo = join(base, "marks-repo");
  const kept = join(base, "marks-repo-worktrees", "kept");
  const gone = join(base, "marks-repo-worktrees", "gone");
  const plain = join(base, "marks-plain");
  const hooks = join(agentDir, "marks-hooks");
  const gitConfig = join(agentDir, "marks.gitconfig");
  for (const path of [repo, plain, hooks]) mkdirSync(path, { recursive: true });
  writeFileSync(gitConfig, "");
  const git = (...args) => execFileSync("git", [
    "-C", repo, "-c", `core.hooksPath=${hooks}`, "-c", "commit.gpgsign=false",
    "-c", "user.name=Pi Web E2E", "-c", "user.email=pi-web-test@example.invalid", ...args,
  ], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitConfig }, timeout: 10_000, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "fixture");
  git("worktree", "add", "-q", "-b", "kept", kept);
  git("worktree", "add", "-q", "-b", "gone", gone);
  const ids = {};
  for (const [name, cwd] of [["main", repo], ["kept", kept], ["gone", gone], ["plain", plain]]) {
    const id = `e2e-marks-${name}`;
    ids[name] = id;
    const entries = [
      { type: "session", version: 3, id, timestamp, cwd },
      { type: "message", id: "marks-user", parentId: null, timestamp, message: { role: "user", content: `E2E marks ${name}` } },
      { type: "message", id: "marks-answer", parentId: "marks-user", timestamp, message: { role: "assistant", content: `E2E marks answer ${name}` } },
    ];
    writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${id}.jsonl`), entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  }
  return { ids, repo, kept, gone, plain, git };
}

/**
 * With no click: the running poll (every 2.5 s), the check it starts and the
 * list it reloads take about 3 s; the margin is for a busy dev server.
 */
const MARK_TIMEOUT_MS = 20_000;

export async function checkMissingFolderMarks({ browser, base, artifacts, fixture, api }) {
  const { ids, repo, gone, plain, git } = fixture;
  const sessions = (await api("/api/sessions")).sessions;
  const plainKey = sessions.find((session) => session.id === ids.plain)?.projectKey;
  const repoKey = sessions.find((session) => session.id === ids.main)?.projectKey;
  assert.ok(plainKey && repoKey, "both projects have their server identity");
  assert.equal(sessions.find((session) => session.id === ids.gone)?.projectRoot, repo, "the worktree belongs to the repository");
  const own = new Set(Object.values(ids));
  assert.ok(sessions.filter((session) => own.has(session.id)).every((session) => !session.cwdMissing && !session.projectRootMissing), "no folder is missing yet");

  for (const mobile of [false, true]) {
    const width = mobile ? 390 : 1280;
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      locale: "en-US", hasTouch: mobile, isMobile: mobile,
    });
    const errors = [];
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
    });
    const group = (key) => page.locator(`[data-row-key=${JSON.stringify(`group:${key}`)}]`);
    // A group's buttons show on hover only: count them hidden or not.
    const plus = (key) => group(key).locator("button[aria-label^='New session in ']");
    const row = (id) => page.locator(`[data-row-key=${JSON.stringify(`session:group:${id}`)}]`);
    const plainName = group(plainKey).locator(".session-tree-group-name");
    const goneBranch = row(ids.gone).locator(".session-tree-branch");
    const keptBranch = row(ids.kept).locator(".session-tree-branch");
    const showSessions = async () => {
      const show = page.getByRole("button", { name: "Show sidebar", exact: true });
      if (await show.isVisible()) await show.click();
    };
    try {
      await page.goto(`${base}/?session=${ids.main}`, { waitUntil: "domcontentloaded" });
      await page.getByText("E2E marks answer main", { exact: true }).waitFor();
      await showSessions();
      await plainName.waitFor();
      await goneBranch.waitFor();
      const marks = async () => (await Promise.all([group(plainKey), group(repoKey), row(ids.gone), row(ids.kept)]
        .map((target) => target.locator(".is-missing").count()))).reduce((a, b) => a + b, 0);
      assert.equal(await marks(), 0, "nothing marked while every folder exists");
      assert.equal(await plus(plainKey).count(), 1);

      // Removed in a shell while the page is open: no click, no reload.
      rmSync(plain, { recursive: true });
      git("worktree", "remove", "--force", gone);
      const removedAt = Date.now();
      await page.locator(`[data-row-key=${JSON.stringify(`group:${plainKey}`)}] .session-tree-group-name.is-missing`).waitFor({ timeout: MARK_TIMEOUT_MS });
      await page.locator(`[data-row-key=${JSON.stringify(`session:group:${ids.gone}`)}] .session-tree-branch.is-missing`).waitFor({ timeout: MARK_TIMEOUT_MS });
      const markedAfter = Date.now() - removedAt;
      assert.equal(await plainName.getAttribute("title"), "Project folder no longer exists");
      assert.equal(await goneBranch.getAttribute("title"), "Worktree folder no longer exists");
      assert.equal(await keptBranch.getAttribute("class"), "session-tree-branch", "a worktree that exists is not marked");
      assert.equal(await group(repoKey).locator(".is-missing").count(), 0, "the repository is not marked");
      assert.equal(await plus(plainKey).count(), 0, "no + for a missing project");
      assert.equal(await plus(repoKey).count(), 1);
      const style = await plainName.evaluate((element) => {
        const computed = getComputedStyle(element);
        return { color: computed.color, line: computed.textDecorationLine };
      });
      assert.deepEqual(style, { color: "rgb(239, 68, 68)", line: "line-through" });
      const branchStyle = await goneBranch.evaluate((element) => {
        const computed = getComputedStyle(element);
        return { color: computed.color, line: computed.textDecorationLine };
      });
      assert.equal(branchStyle.line, "line-through");
      assert.equal(branchStyle.color, await keptBranch.evaluate((element) => getComputedStyle(element).color), "a missing worktree keeps the branch's color");
      await page.screenshot({ path: join(artifacts, `missing-folder-marks-${width}.png`) });

      // Its ⋯ menu has no "Open in new tab"; the repository's still has.
      const menuItems = async (key) => {
        await group(key).hover();
        await group(key).locator("button[aria-haspopup='menu']").click();
        const menu = page.getByRole("menu");
        await menu.waitFor();
        const names = (await menu.getByRole("menuitem").allInnerTexts()).map((text) => text.split("\n")[0].trim());
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
        return names;
      };
      const plainItems = await menuItems(plainKey);
      assert.ok(plainItems.includes("Open in Files") && !plainItems.includes("Open in new tab"), `menu items: ${plainItems.join(" | ")}`);
      assert.ok((await menuItems(repoKey)).includes("Open in new tab"));

      // Its chats still open.
      const toggle = group(plainKey).locator(".session-tree-group-toggle");
      if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
      await row(ids.plain).locator(".session-tree-main").click();
      await page.getByText("E2E marks answer plain", { exact: true }).waitFor();
      await showSessions();

      // The folder menu above a fresh composer leaves it out.
      await group(repoKey).hover();
      await group(repoKey).getByRole("button", { name: /^New session in / }).click();
      const projectButton = page.locator(".new-session-hero .project-picker-button.is-project");
      await projectButton.click();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      const choices = await menu.locator("[role='menuitemradio'], [role='menuitem']").allInnerTexts();
      assert.ok(choices.some((text) => text.includes("marks-repo")), `choices: ${choices.join(" | ")}`);
      assert.ok(!choices.some((text) => text.includes("marks-plain")), `choices: ${choices.join(" | ")}`);
      await page.keyboard.press("Escape");
      await showSessions();

      // Back again: the marks go, still without a click.
      mkdirSync(plain);
      git("worktree", "prune");
      git("worktree", "add", "-q", gone, "gone");
      await page.locator(`[data-row-key=${JSON.stringify(`group:${plainKey}`)}] .session-tree-group-name:not(.is-missing)`).waitFor({ timeout: MARK_TIMEOUT_MS });
      await page.locator(`[data-row-key=${JSON.stringify(`session:group:${ids.gone}`)}] .session-tree-branch:not(.is-missing)`).waitFor({ timeout: MARK_TIMEOUT_MS });
      assert.equal(await marks(), 0);
      assert.equal(await plus(plainKey).count(), 1);
      assert.deepEqual(errors, [], `Browser errors at width ${width}`);
      console.log(`PASS: ${width}px folders removed and restored outside Pi Web are marked and unmarked without a click (marked after ${markedAfter} ms)`);
    } catch (error) {
      await page.screenshot({ path: join(artifacts, `missing-folder-marks-${width}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
}
