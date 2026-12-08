import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack");
const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), "thinking-translation-e2e-"));
let browser;
try {
  // Bundle the actual component for a real React mount, without starting Pi,
  // a Next server, or any session/model process. Nothing in the app is stubbed.
  const loader = join(scratch, "typescript.cjs");
  const entry = join(scratch, "fixture.js");
  await writeFile(loader, `const ts = require(${JSON.stringify(require.resolve("typescript"))});
    module.exports = function (source) {
      return ts.transpileModule(source, { fileName: this.resourcePath, compilerOptions: {
        module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
      } }).outputText;
    };`);
  await writeFile(entry, `import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { MessageView, ThinkingBlock } from "@/components/MessageView";
    import { I18nProvider } from "@/hooks/useI18n";
    const root = createRoot(document.getElementById("fixture"));
    const companion = createRoot(document.getElementById("companion"));
    window.mountCompanion = () => flushSync(() => companion.render(React.createElement(I18nProvider, null,
      React.createElement(ThinkingBlock, { block: { type: "thinking", thinking: "Another already open thought." }, blockIndex: 1 }))));
    window.setThinking = ({ text, deferred = false, finished = true, entryId = "entry", blockIndex = 0 }) =>
      flushSync(() => root.render(React.createElement(I18nProvider, null,
        React.createElement(ThinkingBlock, { block: { type: "thinking", thinking: text, deferred },
          sessionId: "fixture-session", entryId, blockIndex, finished, duration: 42 }))));
    window.unmountThinking = () => flushSync(() => root.render(null));
    window.mountOffscreen = () => flushSync(() => companion.render(React.createElement(I18nProvider, null,
      React.createElement("div", { style: { marginTop: 5000 } }, Array.from({ length: 20 }, (_, i) =>
        React.createElement("div", { key: i, style: { marginBottom: 1000 } }, React.createElement(ThinkingBlock, { block: { type: "thinking", thinking: "Offscreen private thought number " + i + "." }, blockIndex: i })))))));
    window.unmountCompanion = () => flushSync(() => companion.render(null));
    window.mountParallelCompanion = text => flushSync(() => companion.render(React.createElement(I18nProvider, null,
      React.createElement(ThinkingBlock, {block:{type:"thinking",thinking:text},blockIndex:9,finished:true}))));
    window.mountReply = ({ text, history = false, entryId = "later-entry-id", timestamp = 123456789 }) => flushSync(() => root.render(React.createElement(I18nProvider, null,
      React.createElement("section", { key: history ? "history" : "stream" }, React.createElement(MessageView, {
        sessionId: "remount-session", entryId: history ? entryId : undefined, isStreaming: !history,
        message: { role: "assistant", provider: "fixture", model: "fixture-model", timestamp,
          content: [{ type: "thinking", thinking: text }] },
      })))));`);
  await new Promise((resolve, reject) => {
    webpack({
      mode: "production", context: root, entry, devtool: false,
      output: { path: scratch, filename: "fixture-bundle.js", publicPath: "/" },
      optimization: { minimize: false },
      resolve: { extensions: [".tsx", ".ts", ".js"], alias: { "@": root }, modules: [join(root, "node_modules"), "node_modules"] },
      module: { rules: [{ test: /\.tsx?$/, use: loader }] },
    }, (error, stats) => error ? reject(error) : stats.hasErrors()
      ? reject(new Error(stats.toString({ all: false, errors: true }))) : resolve());
  });
  const bundle = await readFile(join(scratch, "fixture-bundle.js"), "utf8");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, timeout: 15_000 });
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, locale: "en-US" });
    page.on("pageerror", error => console.error(error));
    page.setDefaultTimeout(5_000);
    page.setDefaultNavigationTimeout(5_000);
    await page.route("http://thinking.test/", route => route.fulfill({
      contentType: "text/html",
      body: '<meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:16px;--font-mono:monospace;--bg:white;--border:#ddd}</style><div id="fixture"></div><div id="companion"></div>',
    }));
    await page.route("**/*", route => route.request().url() === "http://thinking.test/" ? route.fallback() : route.abort());
    await page.goto("http://thinking.test/");
    await page.evaluate(() => {
      window.calls = [];
      window.historyText = "A full historical thought.";
      window.posts = [];
      window.pending = new Map();
      window.lateAbort = new Set();
      window.configured = true;
      window.failNext = false;
      window.fetch = (url, init) => {
        if (url.startsWith("/api/sessions/")) {
          window.calls.push("history");
          return new Promise(resolve => window.pending.set("history", [() => resolve(Response.json({ thinking: window.historyText }))]));
        }
        if (url !== "/api/thinking-translation") throw Error(`Unexpected URL: ${url}`);
        if (init.method === "GET") { window.calls.push("status"); return Promise.resolve(Response.json({ enabled: window.configured })); }
        const payload = JSON.parse(init.body);
        const { text } = payload;
        window.posts.push(payload);
        window.calls.push(text);
        if (window.failNext) {
          const status = typeof window.failNext === "number" ? window.failNext : 429;
          window.failNext = false;
          return Promise.resolve(Response.json({ error: "unavailable" }, { status }));
        }
        if (window.autoTranslate) return Promise.resolve(Response.json({ translation: `译：${text}` }));
        // Deliberately deliver after abort too, to exercise the stale-result gate.
        init.signal.addEventListener("abort", () => {
          window.calls.push(`aborted:${text}`);
          // Only the stale-callback regressions intentionally keep an aborted fetch alive.
          if (!window.lateAbort.has(text)) {
            const requests = window.pending.get(text) ?? [];
            requests.find(request => !request.settled)?.reject(new DOMException("Aborted", "AbortError"));
          }
        });
        return new Promise((resolve, reject) => {
          const requests = window.pending.get(text) ?? [];
          let settled = false;
          const finish = translation => {
            if (settled) return;
            settled = true;
            finish.settled = true;
            resolve(Response.json({ translation }));
          };
          finish.settled = false;
          finish.fail = () => { if (!settled) { settled = true; finish.settled = true; resolve(Response.json({error:"unavailable"},{status:502})); } };
          finish.reject = error => { if (!settled) { settled = true; finish.settled = true; reject(error); } };
          requests.push(finish);
          window.pending.set(text, requests);
        });
      };
    });
    await page.addScriptTag({ content: bundle });
    const set = (props) => page.evaluate(p => window.setThinking(p), props);
    const calls = () => page.evaluate(() => window.calls);
    const posts = () => page.evaluate(() => window.posts);
    const waitCall = (call) => page.waitForFunction(x => window.calls.includes(x), call);
    const release = (text, translated, index = 0) => page.evaluate(async ([key, value, request]) => {
      window.pending.get(key)[request](value);
      // Allow the response and a resulting React commit to run before asserting absence.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, [text, translated, index]);
    const content = page.locator('#fixture [style*="white-space: pre-wrap"]');
    const fixture = page.locator("#fixture");
    const checkbox = fixture.getByRole("checkbox", { name: "Baidu auto-translation" });
    const thinking = fixture.getByRole("button", { name: /^Thinking:/ });
    const companion = page.locator("#companion");
    const companionButton = companion.getByRole("button", { name: /^Thinking:/ });
    await page.evaluate(() => window.mountCompanion());
    await companionButton.click();
    const original = "Original English thought.\nA path: /" + "x".repeat(900);
    await set({ text: original });
    assert.deepEqual(await calls(), []);
    await thinking.click();
    assert.equal(await content.textContent(), original);
    assert.equal(await checkbox.isChecked(), false);
    assert.deepEqual(await calls(), []);
    const disclosure = fixture.getByText("When enabled, English thinking text, including the visible opening of collapsed blocks near the screen, is sent to Baidu for translation into Simplified Chinese.", { exact: true });
    assert.equal(await disclosure.isVisible(), true, `privacy disclosure at ${width}px`);
    const disclosureId = await disclosure.getAttribute("id");
    assert.ok(disclosureId);
    assert.equal(await checkbox.getAttribute("aria-describedby"), disclosureId);
    assert.equal(await disclosure.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const card = element.closest("#fixture").getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility === "visible" && Number(style.opacity) > 0
        && rect.left >= Math.max(0, card.left) && rect.right <= Math.min(clientWidth, card.right)
        && rect.top >= Math.max(0, card.top) && rect.bottom <= Math.min(clientHeight, card.bottom);
    }), true, `privacy disclosure must fit visibly before opt-in at ${width}px`);
    assert.deepEqual(await posts(), [], `no POST before opt-in at ${width}px`);
    await checkbox.check();
    await waitCall("Original English thought.");
    assert.equal(await companion.getByRole("checkbox").isChecked(), false);
    // Already open companions still require their own explicit expansion/enable.
    assert.deepEqual((await calls()).filter(call => call.startsWith("Another already open")), []);
    await companionButton.click();
    await waitCall("Another already open thought.");
    await release("Another already open thought.", "相邻思考的译文");
    assert.equal(await content.textContent(), original);
    const htmlText = '<img src=x onerror="window.bad=true">已翻译';
    await release("Original English thought.", htmlText);
    await page.waitForFunction(value => document.querySelector('#fixture [style*="white-space: pre-wrap"]').textContent.includes(value), htmlText);
    assert.equal(await page.locator("#fixture img").count(), 0);
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= document.documentElement.clientWidth
      && document.querySelector("#fixture").scrollWidth <= document.querySelector("#fixture").clientWidth), true, `overflow at ${width}px`);
    await checkbox.uncheck();
    assert.equal(await content.textContent(), original);
    await checkbox.check();
    await page.waitForFunction(() => document.querySelector('#fixture [style*="white-space: pre-wrap"]').textContent.includes("已翻译"));
    assert.equal((await calls()).filter(call => call === "Original English thought.").length, 1);

    await page.evaluate(() => window.lateAbort.add("Old pending thought."));
    await set({ text: "Old pending thought." });
    await waitCall("Old pending thought.");
    await set({ text: "A replacement thought." });
    await waitCall("A replacement thought.");
    await waitCall("aborted:Old pending thought.");
    await release("Old pending thought.", "过期翻译");
    assert.equal(await content.textContent(), "A replacement thought.");
    await thinking.click();
    await waitCall("aborted:A replacement thought.");
    await page.evaluate(() => { document.getElementById("fixture").style.marginTop = "3000px"; });
    await page.waitForTimeout(60);
    const beforeCollapsed = (await posts()).length;
    await set({ text: "Offscreen untouched thought." });
    await page.waitForTimeout(30);
    assert.equal((await posts()).length, beforeCollapsed);

    await page.evaluate(() => { document.getElementById("fixture").style.marginTop = "0"; });
    await set({ text: "Only a history preview", deferred: true, entryId: "history" });
    await thinking.click();
    await waitCall("history");
    const beforeHistory = await calls();
    assert.equal(beforeHistory.filter(call => call === "history").length, 1);
    await page.waitForTimeout(40);
    assert.deepEqual((await calls()).filter(call => call !== "status"), beforeHistory.filter(call => call !== "status"));
    await release("history");
    await waitCall("A full historical thought.");
    await release("A full historical thought.", "完整历史翻译");
    await page.getByText("完整历史翻译", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("pi-thinking-baidu-translation")), "true");

    await page.evaluate(() => { window.failNext = true; });
    await set({ text: "Retry only on request." });
    await page.getByRole("status").getByText("Translation unavailable.", { exact: false }).waitFor();
    assert.equal(await content.textContent(), "Retry only on request.");
    await checkbox.uncheck();
    await checkbox.check();
    await page.waitForFunction(() => window.calls.filter(x => x === "Retry only on request.").length === 2);
    await release("Retry only on request.", "重试成功");
    await page.getByText("重试成功", { exact: true }).waitFor();

    const head = "A finalized English line.";
    const middle = "A delayed second thought.";
    const tail = "One last unfinished sentence.";
    const streamStart = (await posts()).length;
    const streamPosts = async () => (await posts()).slice(streamStart);
    await set({ text: `${head}\nA delayed`, finished: false });
    await waitCall(head);
    if (width === 1280) await page.waitForTimeout(820);
    assert.deepEqual(await streamPosts(), [{ text: head }]);
    // Finish the second line while still streaming and while the first POST is pending.
    const live = `${head}\n${middle}\nOne last`;
    await set({ text: live, finished: false });
    await waitCall(middle);
    assert.deepEqual(await streamPosts(), [{ text: head }, { text: middle }]);
    await release(middle, "第二段");
    assert.equal(await content.textContent(), `${head}\n第二段\nOne last`);
    await release(head, "第一段");
    assert.equal(await content.textContent(), "第一段\n第二段\nOne last");
    await set({ text: `${head}\n${middle}\n${tail}`, finished: false });
    assert.deepEqual(await streamPosts(), [{ text: head }, { text: middle }]);
    await set({ text: `${head}\n${middle}\n${tail}`, finished: true });
    await waitCall(tail);
    await release(tail, "第三段");
    assert.equal(await content.textContent(), "第一段\n第二段\n第三段");
    assert.deepEqual(await streamPosts(), [{ text: head }, { text: middle }, { text: tail }]);

    if (width === 1280) {
      const parallelLines = Array.from({ length: 11 }, (_, i) => `Parallel segment ${i}.`);
      const parallelSource = parallelLines.join("\n");
      const parallelAt = (await posts()).length;
      await set({ text: parallelSource, finished: true, entryId: "ten-way-parallel" });
      await page.waitForFunction(start => window.posts.length >= start + 10, parallelAt);
      await page.waitForTimeout(80);
      assert.deepEqual((await posts()).slice(parallelAt), parallelLines.slice(0, 10).map(text => ({ text })));
      assert.equal(await content.textContent(), parallelSource);
      for (let i = 9; i >= 2; i--) await release(parallelLines[i], `译文${i}`);
      const partialExpected = `${parallelLines[0]}\n${parallelLines[1]}\n${parallelLines.slice(2, 10).map((_, i) => `译文${i + 2}`).join("\n")}\n${parallelLines[10]}`;
      await page.waitForFunction(expected => document.querySelector('#fixture [style*="white-space: pre-wrap"]')?.textContent === expected, partialExpected);
      await release(parallelLines[1], "译文1");
      await waitCall(parallelLines[10]);
      const missingFirstExpected = `${parallelLines[0]}\n译文1\n${parallelLines.slice(2, 10).map((_, i) => `译文${i + 2}`).join("\n")}\n${parallelLines[10]}`;
      await page.waitForFunction(expected => document.querySelector('#fixture [style*="white-space: pre-wrap"]')?.textContent === expected, missingFirstExpected);
      await release(parallelLines[0], "译文0");
      await release(parallelLines[10], "译文10");
      await page.waitForFunction(expected => document.querySelector('#fixture [style*="white-space: pre-wrap"]')?.textContent === expected, parallelLines.map((_, i) => `译文${i}`).join("\n"));
      assert.deepEqual((await posts()).slice(parallelAt), parallelLines.map(text => ({ text })));
      console.log("PASS: 10 POSTs in flight, 11th deferred, reverse-order responses render by source position and missing first remains verbatim");
    }

    if (width === 1280) {
      const overlap = ["Overlap successful segment.", "Overlap failing segment.", "Overlap cancelled segment."];
      const at = (await posts()).length;
      await set({text:overlap.join("\n"),entryId:"failure-overlap"});
      await waitCall(overlap[2]);
      await release(overlap[0], "保留的成功译文");
      await page.waitForFunction(() => document.querySelector('#fixture [style*="white-space: pre-wrap"]').textContent.startsWith("保留的成功译文"));
      await page.evaluate(text => window.pending.get(text)[0].fail(),overlap[1]);
      await waitCall(`aborted:${overlap[2]}`);
      await page.getByRole("status").getByText("Translation unavailable.",{exact:false}).waitFor();
      assert.equal(await content.textContent(),`保留的成功译文\n${overlap[1]}\n${overlap[2]}`);
      await page.waitForTimeout(80);
      assert.deepEqual((await posts()).slice(at),overlap.map(text=>({text})));
      console.log("PASS: final failure cancels sibling and pauses without losing successful out-of-order results");
    }

    if (width === 1280) {
      const left=Array.from({length:6},(_,i)=>`Left block segment ${i}.`);
      const right=Array.from({length:6},(_,i)=>`Right block segment ${i}.`);
      const at=(await posts()).length;
      await set({text:left.join("\n"),entryId:"cross-block-limit"});
      await page.waitForFunction(start=>window.posts.length===start+6,at);
      await page.evaluate(text=>{window.unmountCompanion();const old=localStorage.getItem("pi-thinking-expanded");localStorage.setItem("pi-thinking-expanded","true");window.mountParallelCompanion(text);if(old===null)localStorage.removeItem("pi-thinking-expanded");else localStorage.setItem("pi-thinking-expanded",old);},right.join("\n"));
      await page.waitForFunction(start=>window.posts.length===start+10,at);
      await page.waitForTimeout(80);
      assert.deepEqual((await posts()).slice(at),[...left,...right.slice(0,4)].map(text=>({text})));
      await release(left[0],"左段成功");
      await waitCall(right[4]);
      assert.equal((await posts()).length,at+11);
      await page.evaluate(()=>{window.unmountCompanion();window.unmountThinking();window.autoTranslate=true;});
      await set({text:"Restore after cross block test.",entryId:"after-cross-block"});
      if(await thinking.getAttribute("aria-expanded")!=="true")await thinking.click();
      await waitCall("Restore after cross block test.");
      await page.evaluate(()=>{window.autoTranslate=false;});
      console.log("PASS: page-global ten-slot cap spans two mounted thinking blocks");
    }

    const reopened = "The same thought after reopening.";
    await page.evaluate(text => window.lateAbort.add(text), reopened);
    await set({ text: reopened });
    await waitCall(reopened);
    await thinking.click();
    await page.evaluate(() => { document.getElementById("fixture").style.marginTop = "3000px"; });
    await waitCall(`aborted:${reopened}`);
    await thinking.evaluate(button => button.click());
    await page.evaluate(() => { document.getElementById("fixture").style.marginTop = "0"; });
    await page.waitForFunction(text => window.pending.get(text)?.length === 2, reopened);
    await release(reopened, "第一次的旧响应", 0);
    assert.equal(await content.textContent(), reopened);
    await release(reopened, "重新展开后的译文", 1);
    assert.equal(await content.textContent(), "重新展开后的译文");
    assert.deepEqual((await posts()).filter(post => post.text === reopened), [{ text: reopened }, { text: reopened }]);

    const interrupted = "Pending request before opt-out.";
    await set({ text: interrupted });
    await waitCall(interrupted);
    await checkbox.uncheck();
    await waitCall(`aborted:${interrupted}`);
    await release(interrupted, "不应显示");
    assert.equal(await content.textContent(), interrupted);
    await checkbox.check();
    await page.waitForFunction(value => window.calls.filter(x => x === value).length === 2, interrupted);
    await checkbox.uncheck();
    await page.evaluate(() => { window.configured = false; });
    await checkbox.check();
    await page.getByText("Baidu translation is not configured.").waitFor();
    const disabledCount = (await calls()).length;
    await set({ text: "A disabled config never retries." });
    await page.waitForTimeout(40);
    assert.equal((await calls()).length, disabledCount);

    // Collapsed previews: true opt-in, natural opening, no background whole-block work.
    await page.evaluate(() => { window.configured = true; window.unmountCompanion(); });
    await checkbox.uncheck();
    await checkbox.check();
    await thinking.click();
    const opening = "Inspect the opening sentence.";
    const rest = "Continue with the second sentence.";
    const paragraph = "A later paragraph stays untouched.";
    const previewAt = (await posts()).length;
    await set({ text: `${opening} ${rest}\n${paragraph}`, entryId: "preview-only" });
    await waitCall(opening);
    assert.deepEqual((await posts()).slice(previewAt), [{ text: opening }]);
    await release(opening, "先检查开头。");
    await page.waitForFunction(() => document.querySelector('#fixture button').textContent.includes("先检查开头。"));
    assert.equal(await content.count(), 0);
    await page.waitForTimeout(80);
    assert.deepEqual((await posts()).slice(previewAt), [{ text: opening }]);
    await thinking.click();
    await waitCall(rest);
    await release(rest, "继续第二句。");
    await waitCall(paragraph);
    await release(paragraph, "后面段落。");
    assert.equal(await content.textContent(), "先检查开头。 继续第二句。\n后面段落。");
    assert.deepEqual((await posts()).slice(previewAt), [opening, rest, paragraph].map(text => ({ text })));
    await thinking.click();
    await set({ text: "A streaming opening", finished: false, entryId: "preview-stream" });
    const streamPreviewAt = (await posts()).length;
    await page.waitForTimeout(820);
    assert.equal((await posts()).length, streamPreviewAt);
    await set({ text: "A streaming opening. More unfinished", finished: false, entryId: "preview-stream" });
    await waitCall("A streaming opening.");
    await release("A streaming opening.", "流式开头。");
    await set({ text: "A streaming opening. More unfinished words", finished: false, entryId: "preview-stream" });
    await page.waitForTimeout(80);
    assert.deepEqual((await posts()).slice(streamPreviewAt), [{ text: "A streaming opening." }]);
    await page.evaluate(() => window.mountOffscreen());
    const offscreenAt = (await posts()).length;
    await page.waitForTimeout(100);
    assert.equal((await posts()).length, offscreenAt);
    await page.evaluate(() => document.querySelector('#companion button').scrollIntoView());
    await waitCall("Offscreen private thought number 0.");
    await page.waitForTimeout(100);
    assert.deepEqual((await posts()).slice(offscreenAt), [{ text: "Offscreen private thought number 0." }]);
    await page.evaluate(() => window.scrollTo(0, 0));
    await waitCall("aborted:Offscreen private thought number 0.");
    await page.evaluate(() => window.unmountCompanion());
    await page.waitForTimeout(50);
    // A folded deferred entry must fetch its real source, not translate the preview.
    const deferredAt = (await posts()).length;
    await page.evaluate(() => { window.historyText = "A new real deferred opening. Another line."; window.pending.delete("history"); });
    await set({ text: "Truncated preview only", deferred: true, entryId: "folded-history" });
    await page.waitForFunction(() => window.pending.has("history"));
    await page.waitForTimeout(40);
    assert.equal((await posts()).length, deferredAt);
    await release("history");
    await waitCall("A new real deferred opening.");
    assert.deepEqual((await posts()).slice(deferredAt), [{ text: "A new real deferred opening." }]);
    await release("A new real deferred opening.", "实际历史开头。");
    await page.waitForFunction(() => document.querySelector('#fixture button').textContent.includes("实际历史开头。"));
    assert.equal(await thinking.getAttribute("aria-expanded"), "false");
    assert.equal((await posts()).some(post => post.text === "Truncated preview only"), false);
    await thinking.click();
    await checkbox.uncheck();
    assert.equal(await content.textContent(), "A new real deferred opening. Another line.");
    const mixedAt = (await posts()).length;
    const mixedOpening = "The sample starts with a plain English sentence.";
    const mixedRest = "The next sentence mentions the label 样例 in its text. The remaining sentences describe the order of the sample cards. Short, simple.";
    const mixedSource = `${mixedOpening} ${mixedRest}`;
    await set({ text: mixedSource, entryId: "mixed-language" });
    await thinking.click();
    await page.evaluate(() => {
      localStorage.setItem("pi-thinking-baidu-translation", "true");
      dispatchEvent(new StorageEvent("storage", {key:"pi-thinking-baidu-translation", newValue:"true"}));
    });
    await waitCall(mixedOpening);
    await release(mixedOpening, "先理解问题。");
    await page.waitForFunction(() => document.querySelector('#fixture button').textContent.includes("先理解问题。"));
    assert.deepEqual((await posts()).slice(mixedAt), [{text:mixedOpening}]);
    await thinking.click();
    await waitCall(mixedRest);
    await release(mixedRest, "继续翻译后面的样例。");
    await page.waitForFunction(() => document.querySelector('#fixture [style*="white-space: pre-wrap"]')?.textContent === "先理解问题。 继续翻译后面的样例。");
    assert.deepEqual((await posts()).slice(mixedAt), [mixedOpening, mixedRest].map(text => ({ text })));
    await checkbox.uncheck();
    assert.equal(await content.textContent(), mixedSource);
    await checkbox.check();
    const chineseAt = (await posts()).length;
    const chineseSource = "这是主要用中文写的一段说明，保留原文，只夹着 some English";
    await set({ text: chineseSource, entryId: "chinese-dominant" });
    await page.waitForTimeout(80);
    assert.equal((await posts()).length, chineseAt);
    assert.equal(await content.textContent(), chineseSource);
    console.log(`PASS: mixed-language opening, expansion and original recovery at ${width}px`);
    console.log(`PASS: folded opening, streaming sentence, offscreen 20-block gate and real deferred source at ${width}px`);

    if (width === 1280) {
      await page.evaluate(() => { window.configured = true; window.autoTranslate = true; });
      const mountReply = async (props) => {
        await page.evaluate(() => { localStorage.setItem("pi-thinking-expanded", "true"); });
        await page.evaluate(p => window.mountReply(p), props);
      };
      const collapseSaved = () => page.evaluate(() => { localStorage.setItem("pi-thinking-expanded", "false"); });
      const lines = Array.from({ length: 129 }, (_, i) => `A distinct standalone thought ${i}.`);
      const text = `${lines.join("\n")}\n`;
      const translated = `${lines.map(line => `译：${line}`).join("\n")}\n`;
      const remountStart = (await posts()).length;
      const expectText = value => page.waitForFunction(expected =>
        document.querySelector('#fixture [style*="white-space: pre-wrap"]')?.textContent === expected, value);
      await mountReply({ text });
      await expectText(translated);
      assert.deepEqual((await posts()).slice(remountStart), lines.map(text => ({ text })));

      // Live and history are different React subtrees; the entry id arrives only in history.
      await collapseSaved();
      await page.evaluate(() => window.unmountThinking());
      assert.equal(await thinking.count(), 0);
      const afterLive = (await posts()).length;
      await mountReply({ text, history: true });
      await expectText(translated);
      assert.deepEqual((await posts()).slice(afterLive), []);
      const additional = "One new historical tail.";
      await mountReply({ text: text + additional, history: true });
      await expectText(translated + `译：${additional}`);
      assert.deepEqual((await posts()).slice(afterLive), [{ text: additional }]);
      const replacement = "An unrelated replacement thought.";
      await page.evaluate(() => window.unmountThinking());
      await mountReply({ text: replacement, history: true });
      await expectText(`译：${replacement}`);
      assert.deepEqual((await posts()).slice(afterLive), [{ text: additional }, { text: replacement }]);
      console.log("PASS: 129 completed segments survive live-to-history remount without repeat POST; changed source resets progress");

      // The original live alias was consumed. A second entry with the same reply key
      // and exact original text cannot inherit it (the standalone cache evicted line 0).
      await page.evaluate(() => { window.autoTranslate = false; window.unmountThinking(); });
      const consumedAt = (await posts()).length;
      await mountReply({ text, history: true, entryId: "second-entry-same-source" });
      await page.waitForFunction(start => window.posts.length > start, consumedAt);
      assert.deepEqual((await posts()).slice(consumedAt), lines.slice(0, 3).map(text => ({text})));
      await page.evaluate(() => { window.autoTranslate = true; window.unmountThinking(); });

      // A known entry ending mid-token must never supply a plan for another entry.
      const entryA = "Inspect this internal";
      const entryB = "Inspect this internal.example/path";
      const collisionAt = (await posts()).length;
      await collapseSaved();
      await page.evaluate(() => window.unmountThinking());
      await mountReply({ text: entryA, history: true, entryId: "entry-a", timestamp: 987 });
      await expectText(`译：${entryA}`);
      await page.evaluate(() => window.unmountThinking());
      await mountReply({ text: entryB, history: true, entryId: "entry-b", timestamp: 987 });
      await expectText("译：Inspect this internal.example/path");
      assert.deepEqual((await posts()).slice(collisionAt), [{ text: entryA }, { text: "Inspect this" }]);

      const failing = "A live translation that fails.";
      const failAt = (await posts()).length;
      const failureStatus = fixture.getByRole("status").getByText("Translation unavailable.", { exact: false });
      await page.evaluate(() => { window.autoTranslate = false; window.failNext = 502; window.unmountThinking(); });
      await mountReply({ text: `${failing}\n`, timestamp: 999 });
      await failureStatus.waitFor();
      assert.deepEqual((await posts()).slice(failAt), [{ text: failing }]);
      await thinking.click();
      await thinking.click();
      await failureStatus.waitFor();
      await page.waitForTimeout(40); // Give an incorrectly scheduled retry time to start.
      assert.deepEqual((await posts()).slice(failAt), [{ text: failing }]);
      await page.evaluate(() => window.unmountThinking());
      await mountReply({ text: `${failing}\n`, history: true, entryId: "failed-entry", timestamp: 999 });
      assert.equal(await thinking.getAttribute("aria-expanded"), "true");
      await failureStatus.waitFor();
      await page.waitForTimeout(40);
      assert.deepEqual((await posts()).slice(failAt), [{ text: failing }]);
      assert.equal(await content.textContent(), `${failing}\n`);
      await checkbox.uncheck();
      await checkbox.check();
      await page.waitForFunction(start => window.posts.length === start + 2, failAt);
      await release(failing, "主动重试的译文");
      await expectText("主动重试的译文\n");
      assert.deepEqual((await posts()).slice(failAt), [{ text: failing }, { text: failing }]);

      const blocked = "A second source fails.";
      const fresh = "A different source may translate.";
      await page.evaluate(() => { window.failNext = 502; });
      await mountReply({ text: blocked, history: true, entryId: "failed-entry", timestamp: 999 });
      await failureStatus.waitFor();
      await mountReply({ text: fresh, history: true, entryId: "failed-entry", timestamp: 999 });
      await waitCall(fresh);
      await release(fresh, "新原文已翻译");
      await expectText("新原文已翻译");
      assert.deepEqual((await posts()).slice(failAt), [failing, failing, blocked, fresh].map(text => ({ text })));
      console.log("PASS: colliding entry identities stay isolated; a live 502 pauses collapse and automatic history, with one explicit retry");

      const failedHead = "A failed line before the collapse.";
      const laterTail = "A new line appears while folded.";
      const grownSource = `${failedHead}\n${laterTail}`;
      const growAt = (await posts()).length;
      await page.evaluate(() => { window.failNext = 502; window.unmountThinking(); });
      await mountReply({ text: `${failedHead}\n`, timestamp: 1111 });
      await failureStatus.waitFor();
      await thinking.click();
      assert.equal(await thinking.getAttribute("aria-expanded"), "false");
      await mountReply({ text: grownSource, timestamp: 1111 });
      assert.equal(await thinking.getAttribute("aria-expanded"), "false");
      await page.evaluate(() => window.unmountThinking());
      await mountReply({ text: grownSource, history: true, entryId: "grown-failure", timestamp: 1111 });
      assert.equal(await thinking.getAttribute("aria-expanded"), "true");
      await failureStatus.waitFor();
      await expectText(grownSource);
      await page.waitForTimeout(40);
      assert.deepEqual((await posts()).slice(growAt), [{ text: failedHead }]);
      await checkbox.uncheck();
      await checkbox.check();
      await page.waitForFunction(start => window.posts.length === start + 3, growAt);
      // Manual retry releases the block: both missing ranges may run concurrently.
      await page.waitForTimeout(40);
      assert.deepEqual((await posts()).slice(growAt), [{ text: failedHead }, { text: failedHead }, {text: laterTail}]);
      await expectText(grownSource);
      console.log("PASS: folded live 502 stays paused after a source append and automatic history; opt-in releases both missing segments");

      const longHead = "A verified lead from the live reply.";
      const shared = `${longHead}\n${"中".repeat(100_000)}`;
      const liveLong = `${shared}甲`;
      const historyLong = `${shared}乙`;
      assert.ok(liveLong.length > 100_000 && liveLong.length === historyLong.length);
      const longAt = (await posts()).length;
      await page.evaluate(() => { window.autoTranslate = true; window.unmountThinking(); });
      await mountReply({ text: liveLong, timestamp: 2222 });
      await expectText(`译：${liveLong}`);
      assert.deepEqual((await posts()).slice(longAt), [{ text: longHead }]);
      await page.evaluate(() => window.unmountThinking());
      await mountReply({ text: historyLong, history: true, entryId: "long-changed-suffix", timestamp: 2222 });
      await failureStatus.waitFor();
      await expectText(historyLong);
      await page.waitForTimeout(40);
      assert.deepEqual((await posts()).slice(longAt), [{ text: longHead }]);
      await mountReply({ text: liveLong, history: true, entryId: "long-original-suffix", timestamp: 2222 });
      await failureStatus.waitFor();
      await expectText(liveLong);
      assert.deepEqual((await posts()).slice(longAt), [{ text: longHead }]);
      console.log("PASS: equal-length sources over the cap with different suffixes neither inherit nor consume the live translation");
    }
    await page.close();
    console.log(`PASS: mounted ThinkingBlock privacy, exact streaming POSTs, stale reopen response, history, cache and width ${width}px`);
  }
} finally {
  await browser?.close();
  await rm(scratch, { recursive: true, force: true });
}
