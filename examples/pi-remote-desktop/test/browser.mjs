// The card in Chrome, as a phone and as a computer use it, against Pi Web's production build and the
// fake driver with a recorded picture: nothing of this computer is recorded or operated, and no permission
// is needed. It takes the installed Google Chrome, as Playwright's Chromium decodes no H.264.
//
//   npm run test:browser              both
//   npm run test:browser -- phone     one of them: phone, computer
//   HEADED=1 npm run test:browser     to watch it
//
// When a step fails, the pages' last pictures, the driver's log and the server's stay in the folder it names.

import assert from "node:assert/strict";
import { copyFileSync, existsSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { build, start } from "./server.mjs";

assert.ok(["darwin", "win32"].includes(platform()), "The extension needs macOS or Windows");
const only = process.argv[2];
assert.ok(only === undefined || only === "phone" || only === "computer", `phone or computer, not ${only}`);

/** The width of the recorded picture. */
const WIDTH = 640;
/** What sound.fixture plays, in Hz. */
const TONES = "440 660";
const folder = mkdtempSync(join(tmpdir(), "pi-remote-desktop-browser-"));
const fake = join(folder, "fake");
const home = join(folder, "home");
mkdirSync(fake);
mkdirSync(home);
copyFileSync(join(import.meta.dirname, "screen.fixture"), join(fake, "fixture"));

// ---- what the driver was asked, a line each

const log = () => (existsSync(join(fake, "log")) ? readFileSync(join(fake, "log"), "utf8").trim().split("\n") : []);
let from = 0;
/** What `news()` tells starts here. */
const fresh = () => { from = log().length; };
const news = () => log().slice(from);
const inputs = (start) => news().filter((line) => line.startsWith(`input ${start}`));
const asked = (text) => news().some((line) => line.includes(text));

async function until(what, name, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(20)) {
    const value = await what();
    if (value) return value;
  }
  throw new Error(`Never came: ${name}`);
}
const step = (name) => console.log(`  ok  ${name}`);

// ---- the pages

let browser;
const pages = new Set();
/** What is taken down at the end, after a failure has been pictured. */
const closing = [];

/** Runs in every frame: `heard()` tells the two loudest tones of what goes to the speakers, or nothing. */
function listenAlong() {
  const { connect } = AudioNode.prototype;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode) {
      const analyser = new AnalyserNode(this.context, { fftSize: 8192, smoothingTimeConstant: 0 });
      connect.call(this, analyser);
      window.heard = () => {
        // A suspended one keeps what it had last.
        if (this.context.state !== "running") return "";
        const levels = new Float32Array(analyser.frequencyBinCount);
        analyser.getFloatFrequencyData(levels);
        const isPeak = (level, bin) => level > -40 && level >= Math.max(...levels.slice(Math.max(0, bin - 5), bin + 6));
        return [...levels.entries()].filter(([bin, level]) => isPeak(level, bin))
          .map(([bin]) => Math.round((bin * this.context.sampleRate) / 8192 / 10) * 10).join(" ");
      };
    }
    return connect.call(this, to, ...rest);
  };
}

async function open(url, options) {
  const context = await browser.newContext(options);
  await context.addInitScript(listenAlong);
  // The same Mac keyboard drives both operating systems, even on a Windows test host.
  await context.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
  const page = await context.newPage();
  pages.add(page);
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (error) => console.log(`  page error: ${error.message}`));
  await page.goto(url);
  await page.locator("textarea").first().waitFor({ timeout: 40_000 });
  return page;
}

/** The card's frame, once it is there. */
async function card(page) {
  const frame = await (await page.locator("iframe[data-web-card]").elementHandle()).contentFrame();
  return {
    frame,
    width: () => frame.evaluate(() => document.querySelector("canvas")?.width),
    note: () => frame.evaluate(() => {
      const note = document.querySelector(".note");
      return !note || note.hidden ? "" : note.innerText;
    }),
    heard: () => frame.evaluate(() => window.heard?.() ?? ""),
    /** The frame's middle, once the panel it is in has slid open. */
    middle: async () => {
      let before;
      const box = await until(async () => {
        const now = await page.locator("iframe[data-web-card]").boundingBox();
        const isStill = JSON.stringify(now) === JSON.stringify(before);
        before = now;
        await delay(80);
        return isStill && now;
      }, "the panel open");
      return [box.x + box.width / 2, box.y + box.height / 2];
    },
  };
}

async function phone(url) {
  const options = { viewport: { width: 412, height: 860 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true, locale: "zh-CN" };
  let page = await open(url, options);
  await page.getByRole("button", { name: "Desktop (/desktop)" }).tap();
  let { frame, width, middle, heard } = await card(page);
  await until(async () => (await width()) === WIDTH, "the picture");
  await until(() => news().some((line) => /^drawn [1-9]/.test(line)), "word that it is drawn");
  const colours = await frame.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const seen = new Set();
    for (let i = 0; i < data.length; i += 4004) seen.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    return seen.size;
  });
  assert.ok(colours > 1, "the picture is blank");
  step("the button under the message box shows the picture");

  assert.ok(!log().includes("sound start"), "nothing is recorded that nobody can hear");
  assert.ok(await frame.getByRole("button", { name: "打开声音" }).isVisible());

  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const [x, y] = await middle();
  /** Puts fingers down, moves them along `path(i)` for i up to `steps`, and lifts them. */
  const gesture = async (fingers, { rest = 40, steps = 0, path } = {}) => {
    await delay(400);
    fresh();
    await touch("touchStart", ...fingers);
    await delay(rest);
    for (let i = 1; i <= steps; i++) {
      await touch("touchMove", ...path(i));
      await delay(16);
    }
    await touch("touchEnd");
  };

  await gesture([[x, y]], { steps: 8, path: (i) => [[x + i * 8, y + i * 4]] });
  await until(() => asked('"do":"control"') && asked('"on":true'), "the control");
  await until(() => inputs("01").length >= 5, "the pointer's moves");
  step("one finger takes the control and moves the pointer");
  await until(async () => (await heard()) === TONES, "the sound");
  await frame.getByRole("button", { name: "关闭声音" }).tap();
  await until(() => news().includes("sound end"), "the end of the sound");
  await until(async () => (await heard()) === "", "silence");
  await gesture([[x, y]]);
  assert.ok(!news().includes("sound start"), "a touch does not turn on what the person turned off");
  await frame.getByRole("button", { name: "打开声音" }).tap();
  await until(async () => (await heard()) === TONES, "the sound again");
  step("the first touch turns the sound on, its button off and on");
  await gesture([[x, y]]);
  await until(() => inputs("0200").length === 2, "a click");
  step("a tap clicks");
  await gesture([[x, y], [x + 60, y]]);
  await until(() => inputs("0201").length === 2, "a right click");
  step("a tap of two fingers clicks right");
  await gesture([[x, y], [x + 60, y]], { steps: 10, path: (i) => [[x, y - i * 8], [x + 60, y - i * 8]] });
  await until(() => inputs("03").length > 0, "scrolling");
  step("two fingers scroll");
  await gesture([[x, y]], { rest: 600, steps: 5, path: (i) => [[x + i * 8, y]] });
  await until(() => inputs("020001").length === 1 && inputs("020000").length === 1, "a drag");
  step("a finger that rests drags");
  await gesture([[x - 20, y], [x + 20, y]], { steps: 12, path: (i) => [[x - 20 - i * 8, y], [x + 20 + i * 8, y]] });
  const scale = await until(() => frame.evaluate(() => {
    const found = Number(/scale\(([\d.]+)\)/.exec(document.querySelector(".picture").style.transform)?.[1]);
    return found > 1.5 && found;
  }), "the zoom");
  assert.equal(inputs("03").length, 0, "a pinch scrolls nothing");
  const sharper = await until(() => news().filter((line) => line.startsWith("drawn")).map((line) => Number(line.split(" ")[4])).find((wide) => wide > 1500), "a larger picture asked for");
  step(`a pinch zooms the picture (${scale.toFixed(2)}x) and asks for a sharper one (${sharper} px)`);

  // Emulation has no keyboard on the screen: the page gets as low as one makes it.
  await frame.locator(".keyboard").tap();
  await until(() => frame.evaluate(() => document.activeElement?.classList.contains("typed")), "the field's focus");
  await page.setViewportSize({ width: 412, height: 520 });
  await until(() => frame.locator(".keys").isVisible(), "the row of keys");
  step("the keyboard's button brings the row of keys");
  fresh();
  const text = Buffer.from("你好 hi");
  await page.keyboard.insertText(text.toString());
  await until(() => news().includes(`input 05${Buffer.from([text.length, 0]).toString("hex")}${text.toString("hex")}`), "the text");
  await frame.getByText("⌘", { exact: true }).tap();
  await page.keyboard.insertText("c");
  await until(() => news().includes("input 06080163"), "⌘C");
  await frame.getByText("esc", { exact: true }).tap();
  await until(() => news().includes("input 0401290000"), "esc");
  step("text, ⌘C and esc arrive");

  fresh();
  await page.context().close();
  pages.delete(page);
  await until(() => asked("unview"), "the end of the view");
  step("closing the page ends the view");
  writeFileSync(join(fake, "windows"), "");
  page = await open(url, options);
  ({ frame, width } = await card(page));
  await until(async () => (await width()) === WIDTH, "the picture again");
  step("opened again, the page has it back");
  await frame.locator(".keyboard").tap();
  await page.setViewportSize({ width: 412, height: 520 });
  await until(() => frame.locator(".keys").isVisible(), "the Windows key row");
  assert.deepEqual(await frame.locator(".keys [aria-pressed]").allTextContents(), ["Ctrl", "Alt", "⇧", "Win"]);
  fresh();
  await frame.getByText("Win", { exact: true }).tap();
  await page.keyboard.insertText("r");
  await until(() => news().includes("input 06080172"), "Win+R");
  await frame.getByText("Ctrl", { exact: true }).tap();
  await page.keyboard.insertText("c");
  await until(() => news().includes("input 06020163"), "Ctrl+C");
  rmSync(join(fake, "windows"));
  step("Windows keys and shortcuts on a phone");
  await page.context().close();
  pages.delete(page);
}

/** The server through a connection that can be cut, as a phone's is between two networks. */
async function cuttable(port) {
  const sockets = new Set();
  let isCut = false;
  const server = createServer((near) => {
    if (isCut) return near.destroy();
    const far = connect(port, "127.0.0.1");
    for (const socket of [near, far]) {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => {
        sockets.delete(socket);
        near.destroy();
        far.destroy();
      });
    }
    near.pipe(far).pipe(near);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const cut = () => {
    isCut = true;
    for (const socket of sockets) socket.destroy();
  };
  return { port: server.address().port, cut, mend: () => { isCut = false; }, close: () => { cut(); server.close(); } };
}

async function computer(url, port) {
  const line = await cuttable(port);
  closing.push(line.close);
  const viewport = { width: 1400, height: 860 };
  const page = await open(url.replace(`:${port}`, `:${line.port}`), { viewport, locale: "en-US" });
  if (only === "computer") {
    await page.locator("textarea").first().fill("/desktop");
    await page.keyboard.press("Enter");
  }
  const here = await card(page);
  await until(async () => (await here.width()) === WIDTH, "the picture");
  step(only === "computer" ? "/desktop shows the picture" : "the picture shows");

  const [x, y] = await here.middle();
  fresh();
  await page.mouse.move(x, y);
  await delay(150);
  assert.equal(inputs("").length, 0, "moving over the picture only looks");
  await page.mouse.click(x, y);
  await until(() => inputs("0200").length === 2, "the first click");
  step("the first click takes the control and counts");
  await until(async () => (await here.heard()) === TONES, "the sound");
  fresh();
  await page.mouse.move(x - 40, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 5 });
  await page.mouse.up();
  await until(() => inputs("020001").length === 1 && inputs("020000").length === 1, "a drag");
  await page.mouse.click(x, y, { button: "right" });
  await until(() => inputs("0201").length === 2, "a right click");
  await page.mouse.wheel(0, 120);
  await until(() => inputs("03").length > 0, "the wheel");
  step("dragging, the right button and the wheel");
  fresh();
  await page.keyboard.type("ab");
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Escape");
  for (const [name, record] of [["a", "05010061"], ["b", "05010062"], ["⌘A", "06080161"], ["esc", "0401290000"]]) {
    await until(() => news().includes(`input ${record}`), name);
  }
  assert.equal(await here.width(), WIDTH, "Esc is the Mac's and closes nothing");
  step("letters, ⌘A and esc");

  fresh();
  await page.mouse.down();
  await until(() => inputs("020001").length === 1, "the button down");
  line.cut();
  await until(async () => /lost/i.test(await here.note()), "word of the lost connection");
  assert.notEqual(await here.width(), WIDTH, "the picture is gone");
  assert.ok(await here.frame.locator(".picture").isHidden(), "and so is its black canvas, behind the note");
  await until(() => asked("unview"), "the end of the view, which lets go of the button", 40_000);
  await until(async () => (await here.heard()) === "", "silence");
  step("a cut connection takes the picture and the sound away and lets go of what was held");
  line.mend();
  await page.mouse.up();
  await until(async () => (await here.width()) === WIDTH, "the picture again", 20_000);
  await until(async () => (await here.heard()) === TONES, "the sound again");
  step("both come back by themselves");
  writeFileSync(join(fake, "soundless"), "");
  await here.frame.getByRole("button", { name: "Turn the sound off" }).click();
  await here.frame.getByRole("button", { name: "Turn the sound on" }).click();
  await here.frame.getByText("Audio is unavailable right now.").waitFor();
  assert.equal(await here.width(), WIDTH, "the picture goes on");
  rmSync(join(fake, "soundless"));
  await here.frame.getByRole("button", { name: "Turn the sound on" }).click();
  await until(async () => (await here.heard()) === TONES, "the sound at the next try");
  step("a Mac that gives no sound is said to, and asked again by the button");

  const other = await open(url, { viewport, locale: "zh-CN" });
  const there = await card(other);
  await until(async () => (await there.width()) === WIDTH, "the second page's picture");
  await until(async () => /another page/.test(await here.note()), "word of it on the first");
  await here.frame.getByRole("button", { name: "Show it here" }).click();
  await until(async () => (await here.width()) === WIDTH, "the first page's picture");
  await until(async () => /另一个页面/.test(await there.note()), "word of it on the second");
  step("one page at a time has the screen, and the other can take it back");

  writeFileSync(join(fake, "denied"), "Accessibility\nScreen & System Audio Recording");
  await there.frame.getByRole("button", { name: "在这里显示" }).click();
  await until(async () => /“辅助功能”和“录屏与系统录音”/.test(await there.note()), "both missing permissions");
  fresh();
  await there.frame.getByRole("button", { name: "在 Mac 上打开设置" }).click();
  await until(() => asked('"permissions"'), "the request for it");
  writeFileSync(join(fake, "denied"), "Screen & System Audio Recording");
  await there.frame.getByRole("button", { name: "重试" }).click();
  await until(async () => /打开“录屏与系统录音”，允许/.test(await there.note()), "the one still missing");
  rmSync(join(fake, "denied"));
  await there.frame.getByRole("button", { name: "重试" }).click();
  await until(async () => (await there.width()) === WIDTH, "the picture once it is given");
  step("missing permissions are named together, asked for, and seen once given");

  // The page that was shown last has the screen.
  writeFileSync(join(fake, "broken"), "");
  process.kill(Number(log().findLast((line) => line.startsWith("start ")).slice(6)));
  await until(async () => /正在重试/.test(await there.note()), "word that it is tried again");
  assert.doesNotMatch(await there.note(), /The driver ended/, "a single failure needs no reason");
  await until(async () => /正在重试.*The driver ended: 3 this computer cannot run it/s.test(await there.note()), "the reason");
  rmSync(join(fake, "broken"));
  await until(async () => (await there.width()) === WIDTH, "the picture once the driver runs", 20_000);
  step("a driver that fails at every start says why, and is tried again");

  writeFileSync(join(fake, "windows"), "");
  writeFileSync(join(fake, "administrator"), "");
  await here.frame.getByRole("button", { name: "Show it here" }).click();
  await until(async () => (await here.width()) === WIDTH, "the Windows picture");
  fresh();
  await page.mouse.click(...await here.middle());
  const warning = here.frame.getByText("Cannot control an app running as administrator.");
  await warning.waitFor();
  assert.ok(await here.frame.locator(".picture").isVisible());
  assert.equal(await here.width(), WIDTH);
  assert.equal(await here.note(), "");
  await warning.waitFor({ state: "hidden" });
  assert.ok(!asked("unview") && !asked('"do":"view"'), "the same view stays open");
  assert.equal(inputs("02").length, 0, "the refused click was dropped");
  rmSync(join(fake, "administrator"));
  await page.mouse.click(...await here.middle());
  await until(() => inputs("0200").length === 2, "the next click after refusal");
  step("an administrator window refuses control without losing the picture");

  fresh();
  await page.keyboard.press("Meta+a");
  await until(() => news().includes("input 0400e00000"), "Ctrl up");
  assert.ok(news().includes("input 0401e00002"), "Ctrl down");
  assert.ok(news().includes("input 06020161"), "Ctrl+A");
  assert.ok(!inputs("04").some((line) => /e[37]00/.test(line)), "no Windows key");
  step("a Mac's Command key sends Ctrl to Windows");

  writeFileSync(join(fake, "locked"), "");
  await there.frame.getByRole("button", { name: "在这里显示" }).click();
  await until(async () => /解锁.*管理员确认框/.test(await there.note()), "the Windows lock or UAC prompt");
  assert.ok(await there.frame.locator(".picture").isHidden());
  rmSync(join(fake, "locked"));
  await until(async () => (await there.width()) === WIDTH, "the picture after unlock", 12_000);
  step("the picture returns after a lock or UAC prompt");
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

build();
const port = await freePort();
const serverLog = openSync(join(folder, "server.log"), "a");
const server = start({
  folder,
  port,
  stderr: serverLog,
  env: { HOME: home, USERPROFILE: home, FAKE_DRIVER: fake, PI_REMOTE_DESKTOP_DRIVER: join(import.meta.dirname, "fake-driver.mjs"), PI_REMOTE_DESKTOP_SOUND: join(import.meta.dirname, "fake-sound.mjs") },
});
closeSync(serverLog);
try {
  await server.ready;
  // A sandboxed frame in a process of its own gets no emulated touches.
  browser = await chromium.launch({ channel: "chrome", headless: !process.env.HEADED, args: ["--disable-features=IsolateSandboxedIframes"] });
  for (const [name, run] of Object.entries({ phone, computer })) {
    if (only !== undefined && only !== name) continue;
    console.log(name);
    await run(server.page, port);
  }
} catch (error) {
  let at = 0;
  for (const page of pages) await page.screenshot({ path: join(folder, `page-${++at}.png`) }).catch(() => {});
  console.error(error);
  console.error(`What there was: ${folder}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const close of closing) close();
  const gone = new Promise((resolve) => server.child.once("exit", resolve));
  if (server.child.exitCode === null && server.child.signalCode === null) {
    server.child.kill("SIGTERM");
    await gone;
  }
  if (!process.exitCode) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
