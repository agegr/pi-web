// Adapted from @Nuctori's script-style CI/E2E fixtures in PR #617 (issue #599).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  checkElementPick,
  checkFilePanel,
  checkFileSelectAll,
  checkMarkdownContents,
  checkLargeHtmlStorage,
  elementPickFixture,
  elementPickOtherFixture,
  filePanelFixture,
  filePanelStylesheet,
  largeStorageFixture,
} from "./file-panel.mjs";
import { cardModuleSource, checkExtensionDialogSizing, checkExtensionDialogs, extensionSource } from "./extension-dialog.mjs";
import { checkEditorSuggestion, suggestionExtensionSource } from "./editor-suggestion.mjs";
import { checkChatAppearance } from "./chat-appearance.mjs";
import { checkChatBidi } from "./chat-bidi.mjs";
import { checkComposerFastTyping, checkComposerFocus, checkComposerPageKeys } from "./composer-focus.mjs";
import { checkCodeBackground } from "./code-background.mjs";
import { checkFoldsFromAnywhere } from "./fold-in-place.mjs";
import { checkMinimapPreviewOpensAtReadingTurn } from "./minimap-preview.mjs";
import { checkLongCards, longCardsEntries } from "./long-cards.mjs";
import { checkStreamingMetrics } from "./streaming-metrics.mjs";
import { checkModelDiscovery } from "./model-discovery.mjs";
import { checkAgentProfileToggle } from "./agent-profiles.mjs";
import { checkModelOrder } from "./model-order.mjs";
import { checkModelContext } from "./model-context.mjs";
import { checkProviderKey } from "./provider-key.mjs";
import { checkModelSelector } from "./model-selector.mjs";
import { checkFilesPlacement, checkPanelSizes, checkRowButtonFocus, checkSavedLayout, showSidebarSessions } from "./sidebar.mjs";
import { checkSessionNavigation } from "./session-navigation.mjs";
import { checkSessionSwipe } from "./session-swipe.mjs";
import { checkProjectNavigation, createProjectNavigationFixtures } from "./project-navigation.mjs";
import { checkDirectoryPicker, createDirectoryPickerFixtures } from "./directory-picker.mjs";
import { checkMissingCwdFork, createMissingCwdForkFixtures } from "./missing-cwd-fork.mjs";
import { checkCopyToProject } from "./copy-to-project.mjs";
import { checkMissingCwdLink, createMissingCwdLinkFixtures } from "./missing-cwd-link.mjs";
import { checkMissingCwdNewSession, createMissingCwdNewSessionFixtures } from "./missing-cwd-new-session.mjs";
import { checkThemes } from "./themes.mjs";
import { checkSkillSearchKeyboard } from "./skill-search-keyboard.mjs";
import { checkManyTabs } from "./many-tabs.mjs";
import { checkBackButton } from "./back-button.mjs";
import { checkPublishedPreviewId } from "./proxy-bypass.mjs";
import { checkMathSelection, checkQuoteFilePreview, checkQuoteSelection } from "./quote-selection.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const mode = process.env.E2E_SERVER_MODE || "dev";
assert.ok(mode === "dev" || mode === "start", "E2E_SERVER_MODE must be dev or start");
assert.ok(mode !== "dev" || !existsSync(join(root, ".next/dev/lock")), "Use a checkout without an active dev server");
const artifacts = join(root, "test-results/e2e");
mkdirSync(artifacts, { recursive: true });
const agentDir = mkdtempSync(join(tmpdir(), "pi-web-e2e-"));
const project = join(agentDir, "project");
const sessionDir = join(agentDir, "sessions", "e2e");
mkdirSync(project);
const previewFile = join(project, "preview.html");
writeFileSync(previewFile, filePanelFixture);
writeFileSync(join(project, "preview.css"), filePanelStylesheet);
const largeStorageFile = join(project, "large-storage.html");
writeFileSync(largeStorageFile, largeStorageFixture);
const elementPickFile = join(project, "pick.html");
writeFileSync(elementPickFile, elementPickFixture);
writeFileSync(join(project, "pick-other.html"), elementPickOtherFixture);
mkdirSync(sessionDir, { recursive: true });
const timestamp = "2026-08-23T00:00:00.000Z";
const LONG = "e2e-long-session";
const BRANCH = "e2e-branch-session";
const RICH = "e2e-rich-session";
const COMPACTED = "e2e-compacted-session";
const APPEND = "e2e-external-append-session";
const CODE_BACKGROUND = "e2e-code-background";
const SHAPE = "e2e-turn-shape-session";
const LONG_CARDS = "e2e-long-cards";
const text = (i) => `E2E message ${String(i).padStart(4, "0")}`;
const shapeAnswer = (i) => `E2E shape answer ${String(i).padStart(3, "0")}`;
const ids = (start, end) => Array.from({ length: end - start }, (_, i) => `e${start + i}`);

function message(id, parentId, role, content) {
  return { type: "message", id, parentId, timestamp, message: { role, content } };
}

function writeSession(id, entries) {
  const header = { type: "session", version: 3, id, timestamp, cwd: project };
  writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${id}.jsonl`),
    [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

let server;
let serverExited;
let browser;
let page;
let context;
let serverError;
const serverLog = createWriteStream(join(artifacts, "server.log"));
const interrupt = () => {
  process.exitCode = 1;
  server?.kill("SIGTERM");
  void browser?.close().catch(() => {});
};
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

try {
  // Seed before startup so the first catalogue scan sees every fixture.
  // One available model, as a user who has signed in has: with none, a fresh
  // composer gives way to the provider list (`ModelOnboarding`). No check sends a
  // prompt to it, and its URL answers nothing.
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      e2e: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "e2e", models: [{ id: "e2e-model", name: "E2E Model" }] },
    },
  }));
  mkdirSync(join(agentDir, "extensions"));
  writeFileSync(join(agentDir, "extensions", "e2e-dialog.js"), extensionSource);
  writeFileSync(join(agentDir, "extensions", "e2e-suggestion.js"), suggestionExtensionSource);
  mkdirSync(join(agentDir, "extensions", "e2e-web"));
  writeFileSync(join(agentDir, "extensions", "e2e-web", "card.js"), cardModuleSource);
  const longEntries = Array.from({ length: 5000 }, (_, i) =>
    message(`e${i}`, i ? `e${i - 1}` : null, i % 2 ? "assistant" : "user", text(i)));
  longEntries.splice(1, 0, message("alternate", "e0", "user", "E2E alternate history branch"));
  writeSession(LONG, longEntries);
  // Turns of user, assistant tool call, tool result, assistant answer: the
  // 50-entry tail starts at an assistant tool call, so the loaded page begins
  // with a Process details group that the landing merges into its turn.
  const shapeEntries = [];
  let shapeParent = null;
  let shapeId = 0;
  const shapeMessage = (role, content, extra = {}) => {
    const id = `sh${shapeId++}`;
    shapeEntries.push({ type: "message", id, parentId: shapeParent, timestamp, message: { role, content, ...extra } });
    shapeParent = id;
    return id;
  };
  for (let i = 0; i < 40; i++) {
    shapeMessage("user", `E2E shape prompt ${i}`);
    shapeMessage("assistant", [
      { type: "thinking", thinking: `E2E shape thinking ${i}` },
      { type: "toolCall", id: `shape-call-${i}`, name: "bash", arguments: { command: `echo ${i}` } },
    ]);
    shapeMessage("toolResult", [{ type: "text", text: `E2E shape output ${i}` }], {
      toolCallId: `shape-call-${i}`, toolName: "bash", isError: false,
    });
    shapeMessage("assistant", [{ type: "text", text: shapeAnswer(i) }]);
  }
  writeSession(SHAPE, shapeEntries);
  writeSession(LONG_CARDS, longCardsEntries(timestamp));
  writeSession(BRANCH, [
    message("root", null, "user", "Branch root"),
    message("old", "root", "assistant", "Inactive branch answer"),
    message("new", "root", "assistant", "Active branch answer"),
  ]);
  const toolResult = message("result", "call", "toolResult", [{ type: "text", text: "E2E tool output" }]);
  Object.assign(toolResult.message, { toolCallId: "t1", toolName: "bash", isError: false });
  const richEntries = [
    message("user", null, "user", "Render **E2E markdown**"),
    message("call", "user", "assistant", [
      { type: "thinking", thinking: "" },
      { type: "thinking", thinking: "E2E intermediate reasoning\nIntermediate thinking details." },
      { type: "text", text: "E2E process paragraph.\n\n".repeat(20) },
      { type: "toolCall", id: "t1", name: "bash", arguments: { command: "echo E2E tool output" } },
    ]),
    toolResult,
    message("answer", "result", "assistant", [
      { type: "thinking", thinking: "" },
      { type: "thinking", thinking: "E2E follow-up reasoning\nFollow-up thinking details." },
      { type: "text", text: "E2E process note\n\n```text\n" + "E2E long fence line\n".repeat(100) + "```" },
      { type: "thinking", thinking: "E2E final reasoning\nFinal thinking details." + "\nOne more line of it.".repeat(100) },
      { type: "text", text:
        "E2E final answer\n```js\nconsole.log('E2E code');\n```\n\n"
        + "| Kind | " + "Long headings should wrap without stretching the table. ".repeat(8) + " |\n| --- | --- |\n"
        + "| Text | " + "Long sentences should wrap while wide tables keep their natural column widths. ".repeat(8) + " |\n"
        + "| 中文 | " + "表格中的长句应该自然换行，多列表格仍然可以横向滚动。".repeat(12) + " |\n"
        + "| URL | https://example.invalid/" + "long-path-segment".repeat(24) + " |\n"
        + "| Code | `" + "long_identifier_".repeat(24) + "` |\n\n"
        + "| " + Array.from({ length: 8 }, (_, i) => `Column ${i + 1}`).join(" | ") + " |\n"
        + "| " + Array(8).fill("---").join(" | ") + " |\n"
        + "| " + Array.from({ length: 8 }, (_, i) => `release-20260901-${String(i + 1).padStart(6, "0")}`).join(" | ") + " |\n\n"
        + "E2E answer paragraph.\n\n".repeat(20)
        + "## E2E reading position\n\n"
        + "E2E answer paragraph.\n\n".repeat(20),
      },
    ]),
  ];
  Object.assign(richEntries.at(-1).message, { provider: "test", model: "E2E Model" });
  writeSession(RICH, richEntries);
  writeSession(CODE_BACKGROUND, [
    message("user", null, "user", "E2E code background"),
    message("answer", "user", "assistant", [{ type: "text", text:
      "```js\nconst x = 1;\n```\n\n```mermaid\ngraph TD\n A --> B\n```",
    }]),
  ]);
  // The default page is 50 *visible* messages (user / assistant / compaction).
  // toolResults ride along free after #810, so 48 tool-call assistants + the
  // final answer + the divider fill that window; the user prompt is the 51st
  // visible entry and must stay outside the first page.
  const compactedEntries = [
    message("user", null, "user", "E2E prompt outside the compacted page"),
    { type: "compaction", id: "compact", parentId: "user", timestamp, summary: "E2E compaction anchor", firstKeptEntryId: "user", tokensBefore: 100 },
  ];
  for (let i = 0; i < 48; i++) {
    compactedEntries.push(message(`call${i}`, compactedEntries.at(-1).id, "assistant", [
      { type: "toolCall", id: `t${i}`, name: "bash", arguments: { command: `echo step${i}` } },
    ]));
    const result = message(`result${i}`, `call${i}`, "toolResult", [{ type: "text", text: `step${i}` }]);
    Object.assign(result.message, { toolCallId: `t${i}`, toolName: "bash", isError: false });
    compactedEntries.push(result);
  }
  compactedEntries.push(message("answer", "result47", "assistant", [{ type: "text", text:
    "E2E compacted answer paragraph.\n\n".repeat(20)
    + "## E2E compacted heading\n\n"
    + "E2E compacted answer paragraph.\n\n".repeat(20),
  }]));
  // pi writes usage on every assistant message, and reads it for the context use
  // after a compaction once the session has a model.
  for (const entry of compactedEntries) {
    if (entry.message?.role !== "assistant") continue;
    entry.message.usage = {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
  }
  writeSession(COMPACTED, compactedEntries);
  writeSession(APPEND, [
    message("root", null, "user", "E2E wrapper root"),
    message("reply", "root", "assistant", "E2E wrapper reply"),
  ]);

  const projectNavigation = createProjectNavigationFixtures({ agentDir, sessionDir, timestamp });
  const directoryPicker = createDirectoryPickerFixtures(agentDir);
  const missingCwdFork = createMissingCwdForkFixtures({ agentDir, sessionDir, timestamp });
  const missingCwdLink = createMissingCwdLinkFixtures({ agentDir, sessionDir, timestamp });
  const missingCwdNewSession = createMissingCwdNewSessionFixtures({ agentDir, sessionDir, timestamp });

  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  const base = `http://127.0.0.1:${port}`;
  // Production goes through the entry every start uses.
  const entry = mode === "start" ? "bin/next-server.js" : "node_modules/next/dist/bin/next";
  server = spawn(process.execPath, [join(root, entry), mode, "-H", "127.0.0.1", "-p", String(port)], {
    cwd: root,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_WEB_PASSWORD: "", NEXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.once("error", (error) => { serverError = error; });
  serverExited = once(server, "exit");
  server.stdout.pipe(serverLog, { end: false });
  server.stderr.pipe(serverLog, { end: false });

  async function api(path, status = 200) {
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, status, path);
    return response.json();
  }

  async function deleteSession(id) {
    const response = await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE", signal: AbortSignal.timeout(30_000) });
    assert.ok(response.ok, `DELETE session ${id} -> ${response.status}`);
  }

  async function post(path, body) {
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    assert.ok(response.ok, `POST ${path} -> ${response.status}`);
    return response.json();
  }

  const deadline = Date.now() + 120_000;
  while (true) {
    if (serverError) throw serverError;
    assert.equal(server.exitCode, null, "Server exited before readiness; see server.log");
    const response = await fetch(`${base}/api/sessions`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (response?.ok) {
      const { sessions } = await response.json();
      assert.deepEqual(sessions.map((session) => session.id).sort(), [LONG, SHAPE, LONG_CARDS, BRANCH, RICH, COMPACTED, APPEND, CODE_BACKGROUND, projectNavigation.id, missingCwdFork.id, missingCwdFork.worktreeId, missingCwdFork.repoChatId, ...missingCwdLink.ids, ...missingCwdNewSession.ids].sort());
      break;
    }
    assert.ok(Date.now() < deadline, "Server readiness timed out; see server.log");
    await delay(250);
  }
  if (mode === "start") await checkPublishedPreviewId({ root, port });

  const detail = await api(`/api/sessions/${LONG}?deferThinking=1&deferMedia=1`);
  assert.deepEqual(detail.context.entryIds, ids(4950, 5000));
  assert.equal(detail.context.messages.length, 50);
  assert.equal(detail.context.hasMore, true);
  assert.ok(JSON.stringify(detail).length < 100_000, "Detail transferred unbounded history");
  const tail = await api(`/api/sessions/${LONG}/context?tail=50`);
  assert.deepEqual(tail.context.entryIds, ids(4950, 5000));
  assert.equal(tail.context.messages.length, 50);
  const selectedBranch = await api(`/api/sessions/${BRANCH}/context?leafId=old`);
  assert.deepEqual(selectedBranch.context.entryIds, ["root", "old"]);
  const rootPage = await api(`/api/sessions/${BRANCH}/context?before=old&tail=1`);
  assert.deepEqual(rootPage.context.entryIds, ["root"]);
  assert.equal(rootPage.context.hasMore, false);
  const beforeRoot = await api(`/api/sessions/${BRANCH}/context?before=root`);
  assert.deepEqual(beforeRoot.context.entryIds, []);
  assert.equal(beforeRoot.context.hasMore, false);
  await api("/api/sessions/e2e-does-not-exist", 404);
  await api("/api/files/..%2F..%2Fetc%2Fpasswd?type=read", 403);
  const compacted = await api(`/api/sessions/${COMPACTED}`);
  assert.equal(compacted.context.entryIds[0], "compact");
  assert.equal(compacted.context.messages.some((entry) => entry.role === "user"), false);
  console.log("PASS: bounded history, branch context, pagination root, and API errors");

  // #632 regression: a live wrapper shadows the session file. Ordinary reads
  // keep that snapshot (two processes writing one JSONL is unsupported). A
  // mount/refresh GET (?force=1) must see the external append and stay stable.
  {
    const file = join(sessionDir, `2026-08-23T00-00-00-000Z_${APPEND}.jsonl`);
    await post(`/api/agent/${APPEND}`, { type: "get_state" });
    const beforeAppend = await api(`/api/sessions/${APPEND}`);
    assert.deepEqual(beforeAppend.context.entryIds, ["root", "reply"], "the wrapper must serve its own snapshot first");
    appendFileSync(file, `${JSON.stringify(message("external", "reply", "assistant", "E2E external append"))}\n`);
    const ordinaryRead = await api(`/api/sessions/${APPEND}`);
    assert.deepEqual(ordinaryRead.context.entryIds, ["root", "reply"], "post-turn reads must not probe disk");
    assert.equal(ordinaryRead.wrapperRebuilt, undefined);
    const afterForce = await api(`/api/sessions/${APPEND}?force=1`);
    assert.deepEqual(afterForce.context.entryIds, ["root", "reply", "external"], "a mount/refresh read must see the external append");
    assert.equal(afterForce.wrapperRebuilt, true);
    const again = await api(`/api/sessions/${APPEND}`);
    assert.deepEqual(again.context.entryIds, ["root", "reply", "external"], "repeated reads must stay stable");
    const appended = await api(`/api/sessions/${APPEND}/context?tail=1`);
    assert.deepEqual(appended.context.entryIds, ["external"], "the appended entry must be readable on its own");
    console.log("PASS: external session-file appends are visible on force/mount reads");
  }

  browser = await chromium.launch();
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    context = await browser.newContext({ viewport, locale: "en-US" });
    await context.tracing.start({ screenshots: true, snapshots: true });
    page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const errors = [];
    const olderResponses = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (event) => { if (event.type() === "error") errors.push(event.text()); });
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
      const url = new URL(response.url());
      if (url.pathname === `/api/sessions/${LONG}/context` && url.searchParams.has("before")) olderResponses.push(response);
    });
    const stateReady = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/sessions/${LONG}/state`);
    await page.goto(`${base}/?session=${LONG}`, { waitUntil: "domcontentloaded" });
    assert.equal((await stateReady).status(), 200);
    await page.getByText(text(4999), { exact: true }).waitFor();
    const latestUser = await page.getByText(text(4998), { exact: true }).elementHandle();
    assert.ok(latestUser, "Latest user message must be mounted before pagination");
    const sentinel = page.getByText("Scroll up to load earlier messages", { exact: true });
    await sentinel.waitFor({ state: "attached" });
    assert.equal(await page.getByText(text(4949), { exact: true }).count(), 0);
    // The minimap numbers turns from the session's first, not the loaded page's (#791):
    // e0..e4949 hold 2475 user messages, so the turn asking text(4998) is 2500.
    const readMinimapTurn = async (screenshot) => {
      const node = page.locator("[data-minimap-node-index='0']");
      await node.waitFor();
      const rect = await node.boundingBox();
      assert.ok(rect);
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const preview = page.locator("[data-minimap-preview-box]");
      const turn = preview.locator("[data-minimap-preview-index]").filter({ hasText: text(4998) });
      const result = {
        number: await turn.locator("span[aria-hidden='true']").first().textContent(),
        earlier: await preview.locator("[data-minimap-preview-earlier]").textContent(),
      };
      await page.screenshot({ path: join(artifacts, screenshot) });
      await page.mouse.move(0, 0);
      await preview.waitFor({ state: "detached" });
      return result;
    };
    if (viewport.width > 600) {
      assert.deepEqual(await readMinimapTurn("minimap-turns-first-page.png"), { number: "2500", earlier: "Earlier turns not loaded: 2475. Click to load" });
    }

    // The row at the viewport top before a page lands must keep its place:
    // the page is inserted above it, and the restore has to run in the same
    // frame as the insert. A passive effect painted the new page at the top
    // first and then moved this row down by the page's height.
    const startAnchorRowSampling = () => page.evaluate(() => {
      const read = () => {
        const container = document.querySelector(".transcript-rows")?.closest(".scrollbar-subtle");
        if (!container) return null;
        const anchor = window.__anchorRowId
          ? container.querySelector(`.transcript-rows > [data-entry-id="${CSS.escape(window.__anchorRowId)}"]`)
          : null;
        return {
          time: performance.now(),
          offset: anchor ? Math.round(anchor.getBoundingClientRect().top - container.getBoundingClientRect().top) : null,
          scrollTop: Math.round(container.scrollTop),
        };
      };
      window.__anchorRowId = null;
      window.__anchorRowSamples = [];
      window.__anchorRowSampling = true;
      const tick = () => {
        if (!window.__anchorRowSampling) return;
        const sample = read();
        if (sample) window.__anchorRowSamples.push(sample);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const stopAnchorRowSampling = () => page.evaluate(() => {
      window.__anchorRowSampling = false;
      return window.__anchorRowSamples;
    });

    // Exercise the real IntersectionObserver and prepend path, twice.
    for (let turn = 0; turn < 2; turn++) {
      const responsesBefore = olderResponses.length;
      await startAnchorRowSampling();
      const responsePromise = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === `/api/sessions/${LONG}/context` && url.searchParams.has("before");
      });
      // Read in the same synchronous step as the scroll: a response that lands
      // before the next evaluate would otherwise have moved the top row already.
      const before = await sentinel.evaluate((element) => {
        element.scrollIntoView({ block: "start", behavior: "instant" });
        const container = document.querySelector(".transcript-rows").closest(".scrollbar-subtle");
        const top = container.getBoundingClientRect().top;
        const row = Array.from(container.querySelectorAll(".transcript-rows > [data-entry-id]"))
          .find((candidate) => candidate.getBoundingClientRect().bottom > top + 1);
        window.__anchorRowId = row?.dataset.entryId ?? null;
        return {
          time: performance.now(),
          entryId: row?.dataset.entryId ?? null,
          offset: row ? Math.round(row.getBoundingClientRect().top - top) : null,
        };
      });
      assert.ok(before.entryId, "A transcript row must sit at the top when the sentinel shows");
      const response = await responsePromise;
      const older = (await response.json()).context;
      const firstMessage = older.messages.find((message) => message.role === "user")?.content;
      assert.equal(typeof firstMessage, "string", "Older page must contain user messages");
      await page.getByText(firstMessage, { exact: true }).waitFor({ state: "attached" });
      await page.waitForTimeout(300);
      const samples = (await stopAnchorRowSampling())
        .filter((sample) => sample.time > before.time && sample.offset !== null);
      assert.ok(samples.length > 0, "The transcript must paint a frame with the anchored row after the sentinel shows");
      const moved = samples.find((sample) => Math.abs(sample.offset - before.offset) > 2);
      assert.equal(moved, undefined,
        `A page landing at the top moved ${before.entryId} from ${before.offset}px to ${moved?.offset}px (scrollTop ${moved?.scrollTop})`);
      assert.equal(olderResponses.length, responsesBefore + 1,
        "A page landing at the top must not fetch the next one without a scroll");
      await page.getByText(text(4999), { exact: true }).evaluate((element) => element.scrollIntoView({ block: "end", behavior: "instant" }));
    }

    // The other half of the fix: hold the page's response, keep scrolling while
    // it is in flight, and the landing must keep the row the reader is on. The
    // sampled check above never scrolls during the request, so it passes
    // without re-capturing the distance.
    {
      let releaseHistory;
      const historyGate = new Promise((resolve) => { releaseHistory = resolve; });
      const contextRoute = `**/api/sessions/${LONG}/context?*`;
      await page.route(contextRoute, async (route) => {
        if (new URL(route.request().url()).searchParams.has("before")) await historyGate;
        await route.continue().catch(() => {});
      });
      try {
        const responsesBefore = olderResponses.length;
        const pendingHistory = page.waitForRequest((request) => {
          const url = new URL(request.url());
          return url.pathname === `/api/sessions/${LONG}/context` && url.searchParams.has("before");
        });
        await sentinel.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
        await pendingHistory;
        // Resolve on the scroll event itself: the re-capture runs in the same
        // dispatch, ahead of this listener, while the gate still holds the page.
        const anchor = await page.evaluate(() => new Promise((resolve) => {
          const container = document.querySelector(".transcript-rows").closest(".scrollbar-subtle");
          const read = () => {
            const top = container.getBoundingClientRect().top;
            const row = Array.from(container.querySelectorAll(".transcript-rows > [data-entry-id]"))
              .find((candidate) => candidate.getBoundingClientRect().bottom > top + 1);
            return {
              entryId: row?.dataset.entryId ?? null,
              offset: row ? Math.round(row.getBoundingClientRect().top - top) : null,
            };
          };
          container.addEventListener("scroll", () => resolve(read()), { once: true });
          container.scrollTop += 600;
        }));
        assert.ok(anchor.entryId, "A row must sit at the viewport top while the page is in flight");
        const responsePromise = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === `/api/sessions/${LONG}/context` && url.searchParams.has("before");
        });
        releaseHistory();
        const response = await responsePromise;
        const older = (await response.json()).context;
        const firstMessage = older.messages.find((message) => message.role === "user")?.content;
        assert.equal(typeof firstMessage, "string", "The delayed page must contain user messages");
        await page.getByText(firstMessage, { exact: true }).waitFor({ state: "attached" });
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const landedOffset = await page.evaluate((entryId) => {
          const container = document.querySelector(".transcript-rows").closest(".scrollbar-subtle");
          const top = container.getBoundingClientRect().top;
          const row = container.querySelector(`.transcript-rows > [data-entry-id="${CSS.escape(entryId)}"]`);
          return row ? Math.round(row.getBoundingClientRect().top - top) : null;
        }, anchor.entryId);
        assert.ok(Math.abs(landedOffset - anchor.offset) <= 2,
          `A page landing must keep ${anchor.entryId} at ${anchor.offset}px after the reader scrolled during the request, not move it to ${landedOffset}px`);
        assert.equal(olderResponses.length, responsesBefore + 1,
          "The delayed page must not fetch the next one without a scroll");
      } finally {
        releaseHistory();
        await page.unroute(contextRoute);
      }
    }
    assert.deepEqual(await latestUser.evaluate((element) => ({
      connected: element.isConnected,
      text: element.textContent,
    })), { connected: true, text: text(4998) }, "Prepending history must preserve existing message nodes");
    await latestUser.dispose();
    assert.ok(olderResponses.length >= 2, "Scrolling must fetch consecutive older pages");
    let oldest = Number(new URL(olderResponses[0].url()).searchParams.get("before")?.slice(1));
    assert.ok(Number.isInteger(oldest), "Older page must include a numeric before cursor");
    for (const response of olderResponses) {
      assert.equal(response.status(), 200);
      assert.equal(new URL(response.url()).searchParams.get("before"), `e${oldest}`);
      const older = (await response.json()).context;
      assert.deepEqual(older.entryIds, ids(oldest - 50, oldest));
      assert.equal(older.messages.length, 50);
      oldest -= 50;
      assert.equal(older.oldestEntryId, `e${oldest}`);
      assert.equal(older.hasMore, true);
    }
    const rendered = await page.getByText(/^E2E message \d{4}$/).allTextContents();
    // The sidebar also displays the first message as the session title.
    assert.deepEqual(rendered.filter((value) => value !== text(0)),
      Array.from({ length: 5000 - oldest }, (_, i) => text(oldest + i)), "Missing, reordered, or duplicate chat messages");
    if (viewport.width > 600) {
      // The minimap lists the turns again a moment after a page lands (its
      // measure is throttled), while `turnsBefore` changes with the page: read
      // too soon, the last page's turns are numbered from the new count.
      let paged;
      for (let attempt = 0; attempt < 20; attempt++) {
        paged = await readMinimapTurn("minimap-turns-paged.png");
        if (paged.number === "2500") break;
        await page.waitForTimeout(100);
      }
      assert.deepEqual(paged, {
        number: "2500",
        earlier: `Earlier turns not loaded: ${oldest / 2}. Click to load`,
      }, "Loading older pages must not renumber minimap turns");
    }
    await page.screenshot({ path: join(artifacts, `history-${viewport.width}.png`) });

    if (viewport.width > 600) {
      await checkMinimapPreviewOpensAtReadingTurn(page, { url: `${base}/?session=${SHAPE}`, lastAnswer: shapeAnswer(39) });
    }

    // A landing in a window wider than the loaded messages, after a re-read,
    // on a session whose page starts inside a turn: the leading segment is a
    // Process details group that the landing rebuilds under its user anchor.
    // The entry row the reader is on keeps its place in every frame.
    {
      await page.goto(`${base}/?session=${SHAPE}`, { waitUntil: "domcontentloaded" });
      await page.getByText(shapeAnswer(39), { exact: true }).waitFor();
      const shapeSentinel = page.getByText("Scroll up to load earlier messages", { exact: true });
      await shapeSentinel.waitFor({ state: "attached" });
      const isShapeOlder = (url) => {
        const parsed = new URL(url);
        return parsed.pathname === `/api/sessions/${SHAPE}/context` && parsed.searchParams.has("before");
      };
      const shapeOlder = [];
      const countShapeOlder = (response) => { if (isShapeOlder(response.url())) shapeOlder.push(response); };
      page.on("response", countShapeOlder);
      try {
        const rowsBeforePaging = await page.locator(".transcript-rows > *").count();
        // Page in two older pages: the window grows past its first page.
        for (let turn = 0; turn < 2; turn++) {
          const pending = page.waitForResponse((response) => isShapeOlder(response.url()));
          await shapeSentinel.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
          await pending;
          await page.waitForTimeout(300);
        }
        assert.ok(await page.locator(".transcript-rows > *").count() > rowsBeforePaging * 2,
          "Two older pages must widen the rendered window");
        // A `!` command ends a run and the history is read again. Under a reader
        // who scrolled up the older pages stay, and their row with them.
        const rereadAfter = async (command) => {
          const reread = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/sessions/${SHAPE}`);
          await page.locator(".chat-input-textarea").fill(command);
          await page.locator(".chat-input-textarea").press("Control+Enter");
          await reread;
        };
        const place = () => page.locator(".transcript-rows").evaluate((rows) => {
          const top = rows.closest(".scrollbar-subtle").getBoundingClientRect().top;
          const row = Array.from(rows.children).find((child) => child.dataset.entryId && child.getBoundingClientRect().bottom > top + 1);
          return { entry: row?.dataset.entryId, offset: row && Math.round(row.getBoundingClientRect().top - top) };
        });
        const placeBefore = await place();
        await rereadAfter("!echo e2e");
        await page.waitForTimeout(300);
        assert.deepEqual(await place(), placeBefore, "A run's end must leave a reader who scrolled up where they are");
        // At the end the loaded messages fall back to one page, while the window
        // keeps its wider size.
        await page.locator(".transcript-rows").evaluate((rows) => new Promise((resolve) => {
          const container = rows.closest(".scrollbar-subtle");
          container.addEventListener("scroll", resolve, { once: true });
          container.scrollTop = container.scrollHeight;
        }));
        await rereadAfter("!echo e2e again");
        await page.waitForFunction((rows) => document.querySelectorAll(".transcript-rows > *").length <= rows + 2, rowsBeforePaging);
        // The loaded page starts with a Process details group (no entry id) and
        // then the turn's answer row.
        const firstRow = await page.locator(".transcript-rows > *").first().evaluate((row) => ({
          entry: row.dataset.entryId ?? null,
          text: (row.textContent ?? "").replace(/\s+/g, " ").slice(0, 30),
        }));
        assert.equal(firstRow.entry, null, `The page must begin with a Process details group, got ${JSON.stringify(firstRow)}`);

        const responsesBefore = shapeOlder.length;
        await page.evaluate(() => {
          window.__shapeSamples = [];
          window.__shapeSampling = true;
          const container = document.querySelector(".transcript-rows").closest(".scrollbar-subtle");
          const rows = document.querySelector(".transcript-rows");
          const top = container.getBoundingClientRect().top;
          const read = () => {
            const anchor = window.__shapeAnchor
              ? rows.querySelector(`:scope > [data-entry-id="${CSS.escape(window.__shapeAnchor)}"]`)
              : null;
            return {
              time: performance.now(),
              offset: anchor ? Math.round(anchor.getBoundingClientRect().top - top) : null,
              scrollTop: Math.round(container.scrollTop),
            };
          };
          window.__shapeReadAnchor = () => {
            const row = Array.from(rows.children)
              .find((child) => child.dataset.entryId && child.getBoundingClientRect().bottom > top + 1);
            return {
              entryId: row?.dataset.entryId ?? null,
              offset: row ? Math.round(row.getBoundingClientRect().top - top) : null,
            };
          };
          const tick = () => {
            if (!window.__shapeSampling) return;
            window.__shapeSamples.push(read());
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        const pending = page.waitForResponse((response) => isShapeOlder(response.url()));
        const before = await shapeSentinel.evaluate((element) => {
          element.scrollIntoView({ block: "start", behavior: "instant" });
          const anchor = window.__shapeReadAnchor();
          window.__shapeAnchor = anchor.entryId;
          return { time: performance.now(), ...anchor };
        });
        assert.ok(before.entryId, "An entry row must sit at the viewport top when the sentinel shows");
        const response = await pending;
        const older = (await response.json()).context;
        const firstMessage = older.messages.find((entry) => entry.role === "user")?.content;
        assert.equal(typeof firstMessage, "string", "The landing page must contain a user message");
        await page.getByText(firstMessage, { exact: true }).waitFor({ state: "attached" });
        await page.waitForTimeout(300);
        const samples = await page.evaluate(() => {
          window.__shapeSampling = false;
          return window.__shapeSamples.filter((sample) => sample.offset !== null);
        });
        const after = samples.filter((sample) => sample.time > before.time);
        assert.ok(after.length > 0, "The transcript must paint a frame with the anchored row after the landing");
        const moved = after.find((sample) => Math.abs(sample.offset - before.offset) > 2);
        assert.equal(moved, undefined,
          `A landing in a wider window moved ${before.entryId} from ${before.offset}px to ${moved?.offset}px (scrollTop ${moved?.scrollTop})`);
        assert.equal(shapeOlder.length, responsesBefore + 1,
          "A landing in a wider window must not fetch the next page without a scroll");
        console.log(`PASS: ${viewport.width}px a landing in a wider window, inside a turn, keeps the reader's row`);
      } finally {
        page.off("response", countShapeOlder);
      }
    }

    await page.goto(`${base}/?session=${BRANCH}`, { waitUntil: "domcontentloaded" });
    await page.getByText("Active branch answer", { exact: true }).waitFor();
    assert.equal(await page.getByText("Inactive branch answer", { exact: true }).count(), 0);
    const thinkingRequests = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.endsWith("/thinking")) thinkingRequests.push(request.url());
    });
    await page.goto(`${base}/?session=${RICH}`, { waitUntil: "domcontentloaded" });
    await page.locator("strong").filter({ hasText: "E2E markdown" }).waitFor();
    await page.locator("pre").filter({ hasText: "console.log('E2E code');" }).waitFor();
    await page.getByText("E2E final answer", { exact: true }).waitFor();
    const processDetails = page.getByRole("button", { name: /^Process details/ });
    const thinking = page.getByRole("button", { name: /^Thinking/ });
    assert.equal(await processDetails.count(), 1);
    assert.equal(await thinking.count(), 0, "All thinking stays inside process details");
    const finalMessage = page.locator("[data-entry-id='answer']");
    const tables = finalMessage.last().locator(".markdown-table-wrap");
    assert.equal(await tables.count(), 2);
    await tables.first().scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    const tableLayout = await tables.evaluateAll(([prose, wide]) => {
      const wraps = (cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getBoundingClientRect().height > parseFloat(getComputedStyle(cell).lineHeight);
      };
      return {
        proseFits: prose.scrollWidth <= prose.clientWidth + 1,
        longCellsWrap: [...prose.querySelectorAll("tr > :last-child")].every(wraps),
        wideScrolls: wide.scrollWidth > wide.clientWidth + 1,
        wideCellsStayOnOneLine: [...wide.querySelectorAll("tbody td")].every((cell) => !wraps(cell)),
      };
    });
    assert.ok(tableLayout.proseFits, "Long table cells must not stretch a two-column table beyond the chat");
    assert.ok(tableLayout.longCellsWrap, "Long headings, sentences, URLs, and inline code must wrap");
    assert.ok(tableLayout.wideScrolls, "Wide tables must retain horizontal scrolling");
    assert.ok(tableLayout.wideCellsStayOnOneLine, "Wide tables must not squeeze ordinary values into narrow columns");
    await page.screenshot({ path: join(artifacts, `markdown-tables-${viewport.width}.png`) });
    console.log(`PASS: ${viewport.width}px wrapping long table cells and scrolling wide tables`);
    assert.equal(await finalMessage.getByRole("button", { name: /^Thinking/ }).count(), 0);
    assert.equal(await finalMessage.getByText("test/E2E Model", { exact: true }).count(), 1);
    assert.equal(thinkingRequests.length, 0);
    await processDetails.click();
    assert.equal(await thinking.count(), 3);
    assert.equal(await thinking.last().innerText(), "E2E final reasoning");
    assert.equal(thinkingRequests.length, 0);
    for (const [index, text] of ["Intermediate thinking details.", "Follow-up thinking details.", "Final thinking details."].entries()) {
      await thinking.nth(index).click();
      await page.getByText(text, { exact: false }).waitFor();
    }
    assert.equal(thinkingRequests.length, 3);
    const processText = await page.locator("[data-process-details]").filter({ has: processDetails }).innerText();
    assert.ok(processText.indexOf("E2E intermediate reasoning") < processText.indexOf("echo E2E tool output"));
    assert.ok(processText.indexOf("echo E2E tool output") < processText.indexOf("E2E follow-up reasoning"));
    assert.ok(processText.indexOf("E2E follow-up reasoning") < processText.indexOf("E2E process note"));
    assert.ok(processText.indexOf("E2E process note") < processText.indexOf("E2E final reasoning"));
    assert.equal(processText.split("E2E final reasoning").length - 1, 1);
    assert.ok(!(await finalMessage.last().innerText()).includes("E2E final reasoning"));
    await checkFoldsFromAnywhere(page, thinking.last(), { block: "[data-thinking]", what: "long thinking" });
    // The only fence in there. Folded, it keeps its first three lines (#2244).
    const longFence = page.locator("[data-process-details] .markdown-code-block");
    const longFenceLines = longFence.locator(".markdown-code-line");
    const firstLineLeft = () => longFenceLines.first().locator(".markdown-code-line-text").evaluate((line) => line.getBoundingClientRect().left);
    const openLeft = await firstLineLeft();
    await checkFoldsFromAnywhere(page, longFence.locator(".markdown-code-fold"), { block: ".markdown-code-block", what: "a long code block" });
    assert.equal(await longFenceLines.count(), 3, "A folded code block must keep its first three lines");
    assert.equal(await firstLineLeft(), openLeft, "Folding a code block must not move its text sideways");
    const foldedFence = await longFence.evaluate((block) => ({
      bottom: block.querySelector("pre").getBoundingClientRect().bottom,
      lastLine: block.querySelector(".markdown-code-line:last-child").getBoundingClientRect().bottom,
    }));
    assert.ok(Math.abs(foldedFence.bottom - foldedFence.lastLine) <= 1, `A folded code block must end at its third line, got ${JSON.stringify(foldedFence)}`);
    await checkLongCards(page, { url: `${base}/?session=${LONG_CARDS}` });
    await page.goto(`${base}/?session=${RICH}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /^Process details/ }).click();
    await page.getByText("echo E2E tool output", { exact: true }).waitFor();
    await page.getByRole("button", { name: /bash.*echo E2E tool output/ }).click();
    await page.getByText("E2E tool output", { exact: true }).waitFor();
    await page.goto(`${base}/?session=${COMPACTED}`, { waitUntil: "domcontentloaded" });
    const heading = page.getByRole("heading", { name: "E2E compacted heading", exact: true });
    await heading.waitFor({ state: "attached" });
    if (viewport.width > 600) {
      const node = page.locator("[data-minimap-node-index='0']");
      await node.waitFor();
      const rect = await node.boundingBox();
      assert.ok(rect);
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const preview = page.locator("[data-minimap-preview-box]");
      await preview.getByRole("button", { name: "E2E compaction anchor", exact: true }).waitFor();
      await preview.getByRole("button", { name: "E2E compacted heading", exact: true }).click();
      await page.waitForFunction(() => {
        const heading = document.querySelector("[data-entry-id='answer'] h2");
        const scroll = heading?.closest(".overflow-y-auto");
        return heading && scroll && Math.abs(heading.getBoundingClientRect().top
          - scroll.getBoundingClientRect().top - scroll.clientHeight * 0.3) < 5;
      });
      await page.screenshot({ path: join(artifacts, "compaction-minimap.png") });

      // A session row of the sidebar's sessions, found by its visible title
      // (the row's tooltip adds message count and time, so no exact title match).
      const sessionRow = (title) => page.locator("#session-sidebar-panel-sessions .session-tree-session").filter({
        has: page.locator(".session-tree-title", { hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }),
      });
      const clickSessionRow = async (title) => {
        await showSidebarSessions(page);
        await sessionRow(title).locator(".session-tree-main").click();
      };
      const selectSession = async (title, entryId) => {
        await clickSessionRow(title);
        await page.locator(`[data-entry-id="${entryId}"]:not([data-message-role])`).waitFor({ state: "visible" });
      };
      const readingOffset = (target) => target.evaluate((element) => (
        element.getBoundingClientRect().top - element.closest(".overflow-y-auto").getBoundingClientRect().top
      ));
      const positionForReading = async (target) => {
        await target.evaluate((element) => {
          const scroll = element.closest(".overflow-y-auto");
          scroll.scrollTop += element.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 120;
        });
        return readingOffset(target);
      };
      await selectSession(text(0), "e4999");
      const olderPage = page.waitForResponse((response) => response.url().includes(`/api/sessions/${LONG}/context?`));
      await page.getByText("Scroll up to load earlier messages", { exact: true }).evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
      await olderPage;
      const olderMessage = page.locator("[data-entry-id='e4920']");
      const olderOffset = await positionForReading(olderMessage);
      await selectSession("Render **E2E markdown**", "user");
      const process = page.getByRole("button", { name: /process details/i });
      await process.click();
      const answerHeading = page.getByRole("heading", { name: "E2E reading position", exact: true });
      const answerOffset = await positionForReading(answerHeading);
      await selectSession(text(0), "e4920");
      assert.ok(Math.abs(await readingOffset(olderMessage) - olderOffset) < 5, "Returning to older history must restore its reading offset");
      await selectSession("Render **E2E markdown**", "user");
      assert.equal(await process.getAttribute("aria-expanded"), "false");
      assert.ok(Math.abs(await readingOffset(answerHeading) - answerOffset) < 5, "Collapsing process details on remount must not displace the answer");

      // Hold pagination until a different branch has loaded, exercising effect cancellation.
      let releaseHistory;
      const historyGate = new Promise((resolve) => { releaseHistory = resolve; });
      const contextRoute = `**/api/sessions/${LONG}/context?*`;
      await page.route(contextRoute, async (route) => {
        if (new URL(route.request().url()).searchParams.has("before")) await historyGate;
        await route.continue().catch(() => {});
      });
      // Context loading is real; avoid starting an agent just to persist the test branch.
      const agentRoute = `**/api/agent/${LONG}`;
      await page.route(agentRoute, (route) => route.fulfill({ json: {} }));
      try {
        // The cached view restores the paged-in window without a page read; drop
        // it, as its expiry or eviction would, so the remount pages history again.
        await page.evaluate((id) => globalThis.__piSessionViewCache?.delete(id), LONG);
        const pendingHistory = page.waitForRequest((request) => request.url().includes(`/api/sessions/${LONG}/context?`) && new URL(request.url()).searchParams.has("before"));
        await clickSessionRow(text(0));
        await pendingHistory;
        await page.getByRole("button", { name: "Branches", exact: true }).click();
        await page.getByText("E2E alternate history branch", { exact: true }).click();
        await page.locator("[data-entry-id='alternate']:not([data-message-role])").waitFor({ state: "visible" });
        await page.screenshot({ path: join(artifacts, "scroll-restore-branch.png") });
      } finally {
        releaseHistory();
        await page.unroute(contextRoute);
        await page.unroute(agentRoute);
      }
      console.log("PASS: session reading offsets, collapsed process details, and cancelled branch restoration");
      await page.goto(`${base}/?session=${COMPACTED}`, { waitUntil: "domcontentloaded" });
      await heading.waitFor({ state: "visible" });
    }
    await page.goto(`${base}/?session=${RICH}`, { waitUntil: "domcontentloaded" });
    await page.locator(".markdown-code-block pre").waitFor();
    await checkFilePanel(page, previewFile);
    await checkLargeHtmlStorage(page, largeStorageFile);
    await checkElementPick(page, elementPickFile);
    await checkExtensionDialogs(page, artifacts, viewport.width);
    await checkExtensionDialogSizing(page, viewport.width);
    await checkComposerFocus(page, { base, sessionId: RICH });
    await checkComposerFastTyping(page, { base, sessionId: RICH });
    await checkComposerPageKeys(page, { base, sessionId: LONG });
    await checkEditorSuggestion(page, { base, sessionId: RICH });
    if (viewport.width > 600) {
      await page.goto(`${base}/?session=${RICH}`, { waitUntil: "domcontentloaded" });
      await page.locator(".markdown-code-block pre").waitFor();
      await checkChatAppearance(page);
      await page.setViewportSize(viewport);
      // Returning from the mobile breakpoint restores the desktop sidebar preference in an effect, so wait for the toggle to settle.
      const hideSidebar = page.getByRole("button", { name: "Hide sidebar", exact: true });
      const showSidebar = page.getByRole("button", { name: "Show sidebar", exact: true });
      await hideSidebar.or(showSidebar).waitFor({ state: "visible" });
      // That effect can also open the sidebar between the visible check and the click, so "Show sidebar" is
      // gone and the click waits its full 30s for a button that will not come back. Retry against a short
      // deadline: only the click's own timeout is ignored, and the wait below still fails if the sidebar
      // never opens.
      for (let attempt = 0; attempt < 5 && !(await hideSidebar.isVisible()); attempt++) {
        await showSidebar.click({ timeout: 1_000 }).catch(() => {});
        await page.waitForTimeout(200);
      }
      await hideSidebar.waitFor({ state: "visible" });
      // The files sit below the sessions on a desktop; Settings › General ›
      // File browser brings the tabs back, and goes back.
      await checkFilesPlacement(page);
      console.log("PASS: files below the sessions by default, tabs from Settings and back");
      await checkModelDiscovery(page);
      await checkProviderKey(page);
      await checkAgentProfileToggle(page);
    }
    await checkModelContext(page);
    await checkModelOrder(page);
    await page.goto(`${base}/?session=${CODE_BACKGROUND}`, { waitUntil: "domcontentloaded" });
    await page.locator(".markdown-code-block pre").waitFor();
    await checkCodeBackground(page);
    await checkChatBidi(page);
    await checkStreamingMetrics(page);
    await checkModelSelector(page, { base, project, artifacts });
    assert.deepEqual(errors, [], `Browser errors at width ${viewport.width}`);
    console.log(`PASS: ${viewport.width}px browser pagination, branch, markdown, code, tool call, and compaction navigation`);
    await context.tracing.stop();
    await context.close();
    context = undefined;
    page = undefined;
  }
  // One session more would push the ones below out of the sidebar's first rows.
  await deleteSession(LONG_CARDS);
  // Last, in its own context and tabs, so the checks above run as before. It
  // restores the sidebar state (pins, archive) and deletes the fork it makes.
  await checkSessionNavigation({
    browser,
    base,
    artifacts,
    a: { id: BRANCH, entry: "new", text: "Active branch answer" },
    b: { id: CODE_BACKGROUND, entry: "answer", text: "const x = 1;" },
    api,
    deleteSession,
  });
  await checkProjectNavigation({ browser, base, artifacts, fixture: projectNavigation, otherSessionId: BRANCH, api, post });
  await checkSessionSwipe({ browser, base, session: BRANCH });
  await checkDirectoryPicker({ browser, base, fixture: directoryPicker });
  await checkMissingCwdFork({ browser, base, artifacts, fixture: missingCwdFork, api, deleteSession });
  await checkCopyToProject({ browser, base, artifacts, source: missingCwdFork.repoChatId, sourceCwd: missingCwdFork.repo, project, target: missingCwdFork.moved, api, deleteSession });
  await checkMissingCwdLink({ browser, base, artifacts, fixture: missingCwdLink });
  await checkMissingCwdNewSession({ browser, base, artifacts, fixture: missingCwdNewSession, api });
  await checkPanelSizes({ browser, base, project });
  await checkRowButtonFocus({ browser, base, session: BRANCH });
  await checkSavedLayout({ browser, base, project, session: { id: BRANCH, text: "Active branch answer" } });
  await checkManyTabs({ browser, base, session: { id: BRANCH, text: "Active branch answer" } });
  await checkThemes({ browser, base, artifacts });
  await checkSkillSearchKeyboard({ browser, base, project, artifacts });
  await checkQuoteSelection({ browser, base, session: { id: BRANCH, text: "Active branch answer" } });
  await checkQuoteFilePreview({ browser, base, project, sessionId: BRANCH });
  await checkMathSelection({ browser, base, project, sessionId: BRANCH });
  await checkMarkdownContents({ browser, base, project, sessionId: BRANCH, artifacts });
  await checkFileSelectAll({ browser, base, project, sessionId: BRANCH });
  await checkBackButton({
    browser,
    base,
    artifacts,
    a: { id: BRANCH, entry: "new" },
    b: { id: CODE_BACKGROUND, entry: "answer" },
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  if (page) await page.screenshot({ path: join(artifacts, "failure.png") }).catch(() => {});
  if (context) await context.tracing.stop({ path: join(artifacts, "trace.zip") }).catch(() => {});
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill("SIGTERM");
    const forceKill = setTimeout(() => server.kill("SIGKILL"), 10_000);
    await serverExited;
    clearTimeout(forceKill);
  }
  serverLog.end();
  rmSync(agentDir, { recursive: true, force: true });
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
