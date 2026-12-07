import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { showSidebarFiles, showSidebarSessions } from "./sidebar.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.ok(!existsSync(join(root, ".next/dev/lock")), "Run in a checkout without an active dev server");
const artifacts = mkdtempSync(join(tmpdir(), "pi-web-terminal-e2e-"));
console.log(`Artifacts: ${artifacts}`);
const agentDir = join(artifacts, "agent");
const workspace = join(artifacts, "workspace-a");
const otherWorkspace = join(artifacts, "workspace-b");
mkdirSync(join(agentDir, "sessions", "test"), { recursive: true });
mkdirSync(workspace);
mkdirSync(otherWorkspace);
writeFileSync(join(workspace, "note.txt"), "File viewer fixture\n");
const timestamp = "2026-09-05T00:00:00.000Z";
for (const [id, cwd, name] of [
  ["terminal-a1", workspace, "Terminal session one"],
  ["terminal-a2", workspace, "Terminal session two"],
  ["terminal-b1", otherWorkspace, "Other workspace session"],
]) {
  writeFileSync(join(agentDir, "sessions", "test", `${id}.jsonl`), [
    { type: "session", version: 3, id, timestamp, cwd },
    { type: "session_info", id: "name", parentId: null, timestamp, name },
    { type: "message", id: "message", parentId: "name", timestamp, message: { role: "user", content: `${name} message` } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const base = `http://127.0.0.1:${port}`;
const log = createWriteStream(join(artifacts, "server.log"));
const server = spawn(process.execPath, [join(root, "node_modules/next/dist/bin/next"), "dev", "-H", "127.0.0.1", "-p", String(port)], {
  cwd: root,
  env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_WEB_PASSWORD: "", NEXT_TELEMETRY_DISABLED: "1", HISTFILE: process.platform === "win32" ? "NUL" : "/dev/null", BASH_SILENCE_DEPRECATION_WARNING: "1", SHELL: process.platform === "win32" ? process.env.SHELL : "/bin/bash" },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.pipe(log, { end: false });
server.stderr.pipe(log, { end: false });
const serverExit = once(server, "exit");
let browser;
try {
  for (let i = 0; ; i++) {
    const response = await fetch(`${base}/api/sessions`).catch(() => null);
    if (response?.ok) break;
    assert.ok(i < 120 && server.exitCode === null, "Server did not become ready");
    await delay(500);
  }
  browser = await chromium.launch();
  // E2E_ONLY=basic,any-tab picks the parts to run.
  const only = process.env.E2E_ONLY?.split(",");
  for (const viewport of only && !only.includes("basic") ? [] : [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, locale: "en-US" });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const errors = [];
    const created = new Set();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/terminal" && request.method() === "POST") created.add(request.postDataJSON().id);
    });
    const ready = () => page.locator(".terminal-panel:visible .is-ready").waitFor();
    const text = () => page.locator(".terminal-panel:visible .xterm-rows").innerText();
    // xterm replaces its character spans asynchronously after a font change/refit.
    const expectFontWeight = (weight, bold = false) => page.waitForFunction(({ weight, bold }) => {
      const panel = [...document.querySelectorAll(".terminal-panel")].find((element) => element.getBoundingClientRect().width > 0);
      const character = panel?.querySelector(`.xterm-rows span${bold ? ".xterm-bold" : ":not(.xterm-bold)"}`);
      return character && getComputedStyle(character).fontWeight === String(weight);
    }, { weight, bold });
    const run = async (command) => {
      await page.locator(".terminal-panel:visible .xterm-helper-textarea").focus();
      await page.keyboard.type(command);
      await page.keyboard.press("Enter");
    };
    const waitOutput = (pattern) => page.waitForFunction((source) => {
      const panel = [...document.querySelectorAll(".terminal-panel")].find((element) => element.getBoundingClientRect().width > 0);
      return new RegExp(source).test(panel?.querySelector(".xterm-rows")?.textContent ?? "");
    }, pattern);
    const showSidebar = async () => {
      const button = page.getByRole("button", { name: "Show sidebar", exact: true });
      if (await button.count()) await button.click();
    };
    // The explorer and its terminal button are in the sidebar's files, the
    // session rows in its sessions: one above the other on a desktop, tabs on a phone.
    const showTab = (name) => (name === "Files" ? showSidebarFiles(page) : showSidebarSessions(page));
    const filesPanel = page.locator("#session-sidebar-panel-files");
    const showPanel = () => page.getByRole("button", { name: "Show file panel", exact: true }).click();
    const hidePanel = async () => {
      const button = page.locator("#file-panel").getByRole("button", { name: "Hide file panel", exact: true, includeHidden: true });
      if (await button.getAttribute("aria-expanded") === "true") await button.click();
    };
    try {
      await page.goto(`${base}/?session=terminal-a1`);
      await page.getByText("Terminal session one message", { exact: true }).waitFor();
      await showSidebar();
      await showTab("Files");
      await page.getByRole("button", { name: "Open workspace terminal", exact: true }).click();
      await ready();
      await run("export PR695_TOKEN=alive; printf '\\nTOKEN:%s:%s\\n' \"$PR695_TOKEN\" \"$$\"");
      await waitOutput("TOKEN:alive:[0-9]+");
      const pid = (await text()).match(/TOKEN:alive:(\d+)/)[1];
      const [id] = created;
      assert.equal(created.size, 1);

      // A font change refits an existing xterm without restarting its shell or SSE.
      const fontConnections = [];
      const trackFontConnections = (request) => {
        // A new shell (POST /api/terminal) or a new stream; the page's list of terminals (GET) is neither.
        const path = new URL(request.url()).pathname;
        if ((path === "/api/terminal" && request.method() === "POST") || /^\/api\/terminal\/[^/]+\/events$/.test(path)) fontConnections.push(request.url());
      };
      page.on("request", trackFontConnections);
      await hidePanel();
      await showSidebar();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("textbox", { name: "Monospace font", exact: true }).fill("monospace");
      await page.getByRole("slider", { name: "Monospace font weight", exact: true }).fill("600");
      await page.keyboard.press("Escape");
      if (viewport.width <= 640) {
        await page.locator(".sidebar-overlay-backdrop").click({ position: { x: viewport.width - 5, y: 100 } });
      }
      await showPanel();
      await ready();
      assert.match(await page.locator(".terminal-panel:visible .xterm-rows").evaluate((el) => getComputedStyle(el).fontFamily), /^monospace,/);
      await expectFontWeight(600);
      await run("printf '\\nFONT:%s:%s\\n' \"$PR695_TOKEN\" \"$$\"");
      await waitOutput(`FONT:alive:${pid}`);
      await run("printf '\\033[1mBOLD_FONT\\033[0m\\n'");
      await expectFontWeight(700, true);
      page.off("request", trackFontConnections);
      assert.deepEqual(fontConnections, [], "Font changes must not recreate terminals or reconnect streams");

      await hidePanel();
      await showSidebar();
      await showTab("Files");
      await page.getByText("note.txt", { exact: true }).click();
      await page.getByText("File viewer fixture", { exact: true }).waitFor();
      assert.equal(await page.locator(".terminal-panel").count(), 1);
      assert.equal(await page.locator(".terminal-panel").isVisible(), false);
      await page.getByRole("tab", { name: "Terminal: workspace-a", exact: true }).click();
      await ready();
      await hidePanel();
      await showSidebar();
      await showTab("Sessions");
      await page.getByText("Terminal session two", { exact: true }).click();
      await showPanel();
      await run("printf '\\nSESSION:%s:%s\\n' \"$PR695_TOKEN\" \"$$\"");
      await waitOutput(`SESSION:alive:${pid}`);

      // The terminal's own theme swaps xterm's palette in place and survives a reload.
      const terminalBackground = () => page.locator(".terminal-panel:visible .xterm-viewport").evaluate((el) => getComputedStyle(el).backgroundColor);
      const appTheme = await page.evaluate(() => document.documentElement.dataset.theme);
      await page.getByRole("button", { name: "Switch terminal to light theme", exact: true }).click();
      await page.locator('.terminal-panel:visible[data-terminal-theme="light"]').waitFor();
      assert.equal(await terminalBackground(), "rgb(251, 251, 252)");
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), appTheme);
      await run("printf '\\nTHEME:%s:%s\\n' \"$PR695_TOKEN\" \"$$\"");
      await waitOutput(`THEME:alive:${pid}`);

      // A program that asks the terminal a question and reads the answer, as vim does when it starts.
      await run("printf '\\033[>c'; read -rs -d c -t 5; printf '\\nQUERY:%s\\n' done");
      await waitOutput("QUERY:done");

      await page.reload();
      await ready();
      await expectFontWeight(600);
      await page.locator('.terminal-panel:visible[data-terminal-theme="light"]').waitFor();
      assert.equal(await terminalBackground(), "rgb(251, 251, 252)");
      await page.getByRole("button", { name: "Switch terminal to dark theme", exact: true }).click();
      assert.equal(await terminalBackground(), "rgb(17, 19, 24)");
      assert.equal(await page.evaluate(() => localStorage.getItem("pi-web:terminal-theme")), "dark");
      await run("printf '\\nREFRESH:%s:%s\\n' \"$PR695_TOKEN\" \"$$\"");
      // The history drawn after the reload holds the question asked above. Its answer typed at
      // the prompt would have joined this command, which then never prints its line.
      await waitOutput(`REFRESH:alive:${pid}`);
      assert.doesNotMatch(await text(), /0;276;0c/, "replayed history must not type terminal answers at the prompt");
      assert.equal(created.size, 1, "refresh must reconnect, not create");

      await context.setOffline(true);
      await page.locator(".terminal-panel:visible .is-connecting").waitFor();
      await context.setOffline(false);
      await ready();
      await run("printf '\\nRECONNECT:%s:%s\\n' \"$PR695_TOKEN\" \"$$\"");
      await waitOutput(`RECONNECT:alive:${pid}`);
      assert.equal(((await text()).match(new RegExp(`REFRESH:alive:${pid}`, "g")) ?? []).length, 1, "reconnect must not replay delivered output");

      // The chat font size also sets the live terminal's (13px at its default) and refits the PTY.
      const xtermFontSize = () => page.locator(".terminal-panel:visible .xterm-rows").evaluate((el) => getComputedStyle(el).fontSize);
      const ptyColumns = async (label) => {
        await run(`printf '\\n${label}:%s\\n' "$(stty size)"`);
        await waitOutput(`${label}:[0-9]+ [0-9]+`);
        return Number((await text()).match(new RegExp(`${label}:\\d+ (\\d+)`))[1]);
      };
      assert.equal(await xtermFontSize(), "13px");
      const columnsBefore = await ptyColumns("COLS_BEFORE");
      fontConnections.length = 0;
      page.on("request", trackFontConnections);
      await hidePanel();
      await showSidebar();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("slider", { name: "Chat & terminal font size", exact: true }).fill("18");
      await page.keyboard.press("Escape");
      if (viewport.width <= 640) {
        await page.locator(".sidebar-overlay-backdrop").click({ position: { x: viewport.width - 5, y: 100 } });
      }
      await showPanel();
      await ready();
      assert.equal(await xtermFontSize(), "17px");
      assert.ok(await ptyColumns("COLS_AFTER") < columnsBefore, "A larger font must refit the PTY to fewer columns");
      page.off("request", trackFontConnections);
      assert.deepEqual(fontConnections, [], "A font size change must not recreate the terminal or reconnect its stream");

      await page.screenshot({ path: join(artifacts, `${viewport.width}.png`), fullPage: true });
      const dimensions = await page.locator(".terminal-panel:visible").evaluate((element) => {
        const panel = element.getBoundingClientRect();
        const screen = element.querySelector(".xterm-screen").getBoundingClientRect();
        return { panelWidth: panel.width, screenWidth: screen.width, screenHeight: screen.height, fits: screen.right <= panel.right + 1 && screen.bottom <= panel.bottom + 1 };
      });
      assert.ok(dimensions.screenWidth > 100 && dimensions.screenHeight > 100 && dimensions.fits, JSON.stringify(dimensions));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

      await page.getByRole("button", { name: "Restart terminal", exact: true }).click();
      await page.waitForFunction((oldId) => {
        const saved = JSON.parse(sessionStorage.getItem("pi-web:terminal-tabs"));
        return saved.tabs.length === 1 && saved.tabs[0].id !== oldId;
      }, id);
      await ready();
      assert.equal((await fetch(`${base}/api/terminal/${id}`)).status, 404);
      await run("exit 7");
      await page.getByText("Process exited with code 7", { exact: true }).waitFor();
      const currentId = await page.evaluate(() => JSON.parse(sessionStorage.getItem("pi-web:terminal-tabs")).tabs[0].id);
      await page.getByRole("button", { name: "Terminate terminal workspace-a", exact: true }).click();
      await page.locator(".terminal-panel").waitFor({ state: "detached" });
      assert.equal((await fetch(`${base}/api/terminal/${currentId}`)).status, 404);

      let releaseCreation;
      const creationResponse = new Promise((resolve) => { releaseCreation = resolve; });
      await page.route("**/api/terminal", async (route) => {
        const response = await route.fetch();
        await creationResponse;
        await route.fulfill({ response });
      });
      await hidePanel();
      await showSidebar();
      await showTab("Files");
      await page.getByRole("button", { name: "Open workspace terminal", exact: true }).click();
      await page.getByRole("button", { name: "Terminate terminal workspace-a", exact: true }).click();
      releaseCreation();
      await page.locator(".terminal-panel").waitFor({ state: "detached" });
      await page.unroute("**/api/terminal");
      for (const terminalId of created) assert.equal((await fetch(`${base}/api/terminal/${terminalId}`)).status, 404);

      await showSidebar();
      await showTab("Files");
      await page.getByRole("button", { name: "Open workspace terminal", exact: true }).click();
      await ready();
      await run("export PR695_WORKSPACE=retained");
      await hidePanel();
      await showSidebar();
      // Switch projects with the files' project menu (its button and items carry the root as title;
      // the menu is portaled to the body, outside the panel).
      await showTab("Files");
      await filesPanel.getByRole("button").and(page.getByTitle(workspace, { exact: true })).first().click();
      await page.getByRole("menuitemradio").and(page.getByTitle(otherWorkspace, { exact: true })).click();
      await page.waitForFunction((root) => document.querySelector("#session-sidebar-panel-files .project-picker-button.is-project")?.title === root, otherWorkspace);
      await page.getByRole("button", { name: "Open workspace terminal", exact: true }).click();
      await ready();
      const workspaceTabs = await page.evaluate(() => JSON.parse(sessionStorage.getItem("pi-web:terminal-tabs")).tabs);
      assert.deepEqual(workspaceTabs.map((tab) => tab.cwd).sort(), [workspace, otherWorkspace].sort());
      const otherId = workspaceTabs.find((tab) => tab.cwd === otherWorkspace).id;
      assert.equal((await (await fetch(`${base}/api/terminal/${otherId}`)).json()).cwd, otherWorkspace);
      await page.getByRole("tab", { name: "Terminal: workspace-a", exact: true }).click();
      await run("printf '\\nWORKSPACE:%s\\n' \"$PR695_WORKSPACE\"");
      await waitOutput("WORKSPACE:retained");
      await page.screenshot({ path: join(artifacts, `${viewport.width}-workspaces.png`), fullPage: true });
      for (const name of ["workspace-a", "workspace-b"]) {
        await page.getByRole("button", { name: `Terminate terminal ${name}`, exact: true }).click();
      }
      await page.locator(".terminal-panel").waitFor({ state: "detached" });
      for (const terminalId of created) assert.equal((await fetch(`${base}/api/terminal/${terminalId}`)).status, 404);
      assert.deepEqual(errors, []);
      console.log(`PASS ${viewport.width}: real shell, files, sessions, refresh, reconnect, restart, exit, close during creation, workspace isolation`);
    } catch (error) {
      await page.screenshot({ path: join(artifacts, `failure-${viewport.width}.png`), fullPage: true });
      console.error(await page.locator("body").innerText());
      throw error;
    } finally {
      await context.close();
    }
  }
  if (!only || only.includes("any-tab")) await findTerminalsFromAnyTab(browser);
} finally {
  await browser?.close();
  server.kill("SIGTERM");
  await serverExit;
  log.end();
}

// --- A new tab finds the terminals no page is connected to ---

async function listTerminals() {
  return (await (await fetch(`${base}/api/terminal`)).json()).terminals;
}

async function closeAllTerminals() {
  for (const { id } of await listTerminals()) await fetch(`${base}/api/terminal/${id}`, { method: "DELETE" });
}

/** A page in its own context (its own sessionStorage, as a new browser tab or window has). */
async function openPage(browser, viewport, session) {
  const context = await browser.newContext({ viewport, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${base}/?session=${session}`);
  await page.getByText(session === "terminal-b1" ? "Other workspace session message" : "Terminal session one message", { exact: true }).waitFor();
  const helpers = {
    context, page, errors,
    async openTerminal() {
      const button = page.getByRole("button", { name: "Show sidebar", exact: true });
      if (await button.count() && await button.isVisible()) await button.click();
      await showSidebarFiles(page);
      await page.getByRole("button", { name: "Open workspace terminal", exact: true }).click();
      await page.locator(".terminal-panel:visible .is-ready").waitFor();
    },
    async run(command) {
      await page.locator(".terminal-panel:visible .xterm-helper-textarea").focus();
      await page.keyboard.type(command);
      await page.keyboard.press("Enter");
    },
    waitOutput(pattern) {
      return page.waitForFunction((source) => {
        const panel = [...document.querySelectorAll(".terminal-panel")].find((element) => element.getBoundingClientRect().width > 0);
        return new RegExp(source).test(panel?.querySelector(".xterm-rows")?.textContent ?? "");
      }, pattern);
    },
    savedTabs: () => page.evaluate(() => JSON.parse(sessionStorage.getItem("pi-web:terminal-tabs") ?? "{\"tabs\":[]}").tabs),
  };
  return helpers;
}

async function findTerminalsFromAnyTab(browser) {
  const desktop = { width: 1440, height: 900 };
  const phone = { width: 390, height: 844 };
  const opened = [];
  try {
    await closeAllTerminals();

    // A tab closed while its program runs: a new desktop tab in another folder opens the panel on
    // the terminal by itself, with the program's output.
    const first = await openPage(browser, desktop, "terminal-a1");
    opened.push(first);
    await first.openTerminal();
    await first.run("date +DATE1-%s; sleep 3; date +DATE2-%s");
    await first.waitOutput("DATE1-[0-9]+");
    const [terminal] = await first.savedTabs();
    await first.context.close();
    await delay(6000);
    const second = await openPage(browser, desktop, "terminal-b1");
    opened.push(second);
    await second.page.locator("#file-panel.right-panel-open").waitFor();
    await second.page.getByRole("tab", { name: "Terminal: workspace-a", exact: true, selected: true }).waitFor();
    await second.waitOutput("DATE1-[0-9]+[\\s\\S]*DATE2-[0-9]+");
    assert.equal((await listTerminals()).find((entry) => entry.id === terminal.id)?.attached, 1);
    console.log("PASS any tab: a new desktop tab opens the panel on a closed tab's terminal");
    await second.context.close();
    await closeAllTerminals();

    // On a phone the panel stays shut, its button shows a dot, and one tap shows the terminal.
    const third = await openPage(browser, phone, "terminal-a1");
    opened.push(third);
    await third.openTerminal();
    await third.run("printf '\\nPHONE:%s\\n' ok");
    await third.waitOutput("PHONE:ok");
    await third.context.close();
    await delay(2000);
    const fourth = await openPage(browser, phone, "terminal-b1");
    opened.push(fourth);
    const button = fourth.page.getByRole("button", { name: "Show file panel: terminals from another tab", exact: true });
    await button.waitFor();
    assert.equal(await fourth.page.locator("#file-panel.right-panel-closed").count(), 1, "the panel stays shut on a phone");
    assert.equal(await button.locator(".file-panel-toggle-dot").count(), 1);
    await button.click();
    await fourth.waitOutput("PHONE:ok");
    console.log("PASS any tab: on a phone the panel stays shut, its button shows a dot, and one tap shows the terminal");
    await fourth.context.close();
    await closeAllTerminals();

    // Two pages in use each keep their own terminal.
    const left = await openPage(browser, desktop, "terminal-a1");
    const right = await openPage(browser, desktop, "terminal-b1");
    opened.push(left, right);
    await left.openTerminal();
    await right.openTerminal();
    // Past the second request, 5 s after loading.
    await delay(7000);
    const leftTabs = await left.savedTabs();
    const rightTabs = await right.savedTabs();
    assert.equal(leftTabs.length, 1);
    assert.equal(rightTabs.length, 1);
    assert.notEqual(leftTabs[0].id, rightTabs[0].id);
    for (const helpers of opened) assert.deepEqual(helpers.errors, []);
    console.log("PASS any tab: two pages in use each keep their own terminal");
  } finally {
    for (const helpers of opened) await helpers.context.close().catch(() => {});
    await closeAllTerminals().catch(() => {});
  }
}
