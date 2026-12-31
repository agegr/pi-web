// The extension's side with a driver that operates nothing: node --test, from the repository's root.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { Viewer } = await jiti.import("../desktop.ts");
const { Decoder, encode, encodeJson, KIND, parseJson } = await jiti.import("../frames.ts");

const folder = mkdtempSync(join(tmpdir(), "pi-remote-desktop-"));
process.env.FAKE_DRIVER = folder;
process.env.PI_REMOTE_DESKTOP_DRIVER = join(import.meta.dirname, "fake-driver.mjs");
process.env.PI_REMOTE_DESKTOP_SOUND = join(import.meta.dirname, "fake-sound.mjs");
test.after(() => rmSync(folder, { recursive: true, force: true }));
const log = () => readFileSync(join(folder, "log"), "utf8").trim().split("\n");

async function waitFor(what) {
  for (const end = Date.now() + 5000; Date.now() < end; await delay(10)) if (what()) return;
  assert.fail(`never: ${what}`);
}

/** A card: asks as the page's does, and keeps what comes. */
function card() {
  const got = [];
  const waiting = new Map();
  let last = 0;
  const decoder = new Decoder((message) => {
    if (message.kind === KIND.answer) return waiting.get(message.id).resolve(parseJson(message.body));
    if (message.kind === KIND.failure) return waiting.get(message.id).reject(parseJson(message.body));
    got.push(message.kind === KIND.event ? { view: message.id, ...parseJson(message.body) } : message);
  });
  const viewer = new Viewer({ send: (bytes) => { decoder.push(bytes); return true; }, close() {} });
  return {
    got,
    viewer,
    ask: (request) => new Promise((resolve, reject) => {
      waiting.set(++last, { resolve, reject });
      viewer.onMessage(encodeJson(KIND.request, last, request));
    }),
    send: (kind, view, bytes) => viewer.onMessage(encode(kind, view, Uint8Array.from(bytes))),
  };
}
const VIEW = { do: "view", codecs: ["h264"], width: 800, height: 600 };

test("the picture and the input pass through, of the view shown alone", async () => {
  const { viewer, ask, send, got } = card();
  const { view, codec } = await ask(VIEW);
  assert.equal(codec, "h264");
  await waitFor(() => got.some(({ kind, id }) => kind === KIND.video && id === view));
  assert.deepEqual(await ask({ do: "control", on: true }), { controls: true });
  assert.ok(got.some((event) => event.view === view && event.used === false));

  send(KIND.input, view, [1, 1, 0, 2, 0]);
  send(KIND.input, view + 1, [1, 9, 9, 9, 9]);
  await waitFor(() => log().includes("input 0101000200"));
  assert.ok(!log().includes("input 0109090909"), "another view's input goes nowhere");
  await assert.rejects(ask({ do: "type", text: "rm -rf" }), { code: "bad_request" }, "a card asks only for the screen");
  viewer.onClose();
  await waitFor(() => log().includes(JSON.stringify({ do: "unview", stream: view })));
});

test("the card that asks last has the screen, and the one before hears so", async () => {
  const [first, second] = [card(), card()];
  await first.ask(VIEW);
  await second.ask(VIEW);
  assert.ok(first.got.some((event) => event.elsewhere === true));
  await assert.rejects(first.ask({ do: "control", on: true }), { code: "gone" });
  assert.deepEqual(await second.ask({ do: "control", on: true }), { controls: true });
  first.viewer.onClose();
  assert.deepEqual(await second.ask({ do: "control", on: true }), { controls: true }, "the first one's end is not the second's");
  second.viewer.onClose();
});

test("what is held comes up once nothing is heard of it", async () => {
  const { viewer, ask, send, got } = card();
  const { view } = await ask(VIEW);
  await ask({ do: "control", on: true });
  send(KIND.holding, view, [1]);
  await delay(2000);
  send(KIND.holding, view, [1]);
  await delay(2000);
  assert.ok(!got.some((event) => event.released), "it is said again and again");
  await waitFor(() => got.some((event) => event.released));
  await waitFor(() => log().at(-1) === "input 07");
  viewer.onClose();
});

test("the sound comes while the card listens, and ends with the view, a locked screen and the sharing", async () => {
  const { viewer, ask, got } = card();
  const heard = (view) => got.filter(({ kind, id }) => kind === KIND.sound && id === view).length;
  const count = (line) => log().filter((one) => one === line).length;
  await assert.rejects(ask({ do: "sound", on: true }), { code: "gone" }, "no sound without the picture");

  const { view } = await ask(VIEW);
  await delay(100);
  assert.equal(heard(view), 0, "none unasked");
  await ask({ do: "sound", on: true });
  await ask({ do: "sound", on: true });
  await waitFor(() => heard(view) > 3);
  assert.equal(count("sound start"), 1);
  await ask({ do: "sound", on: false });
  await waitFor(() => count("sound end") === 1);
  const before = heard(view);
  await delay(100);
  assert.equal(heard(view), before);

  for (const [n, event] of [{ locked: true }, { stopped: "stopped there", byPerson: true }].entries()) {
    const next = await ask(VIEW);
    await ask({ do: "sound", on: true });
    await waitFor(() => heard(next.view) > 0);
    writeFileSync(join(folder, "event"), JSON.stringify(event));
    await ask({ do: "ping" });
    rmSync(join(folder, "event"));
    await waitFor(() => count("sound end") === n + 2);
  }

  const last = await ask(VIEW);
  await ask({ do: "sound", on: true });
  await waitFor(() => heard(last.view) > 0);
  viewer.onClose();
  await waitFor(() => count("sound end") === 4);
});

test("a Mac that gives no sound says so, and the picture goes on", async () => {
  const { viewer, ask, got } = card();
  await ask(VIEW);
  writeFileSync(join(folder, "soundless"), "");
  await ask({ do: "sound", on: true });
  await waitFor(() => got.some((event) => event.silent === "macOS gives no sound"));
  rmSync(join(folder, "soundless"));
  assert.deepEqual(await ask({ do: "control", on: true }), { controls: true });
  viewer.onClose();
});

const BOTH = ["Accessibility", "Screen & System Audio Recording"];
/** Leaves `names` missing on this Mac, or nothing. */
const deny = (...names) => writeFileSync(join(folder, "denied"), names.join("\n"));

test("everything macOS does not allow yet is told at once, before any picture", async () => {
  const { viewer, ask, got } = card();
  deny(...BOTH);
  await assert.rejects(ask(VIEW), { code: "not_permitted", permissions: BOTH, holder: "Terminal" });
  // The person gives one, and hears of the other before they see a screen they cannot control.
  deny(BOTH[0]);
  await assert.rejects(ask(VIEW), { code: "not_permitted", permissions: [BOTH[0]], holder: "Terminal" });
  assert.deepEqual(got, []);
  deny();
  const starts = () => log().filter((line) => line.startsWith("start")).length;
  const before = starts();
  await ask(VIEW);
  assert.equal(starts(), before + 1);
  assert.deepEqual(await ask({ do: "control", on: true }), { controls: true });
  viewer.onClose();
});

test("a permission given after macOS was asked for it counts at the first try", async () => {
  const { viewer, ask } = card();
  deny(...BOTH);
  await assert.rejects(ask(VIEW), { code: "not_permitted" });
  await ask({ do: "permissions" });
  deny();
  await ask(VIEW);
  viewer.onClose();
});

test("a locked screen comes before a missing permission: it is tried again by itself", async () => {
  const { viewer, ask } = card();
  deny(BOTH[0]);
  writeFileSync(join(folder, "locked"), "");
  await assert.rejects(ask(VIEW), { code: "locked" });
  rmSync(join(folder, "locked"));
  await assert.rejects(ask(VIEW), { code: "not_permitted", permissions: [BOTH[0]] });
  deny();
  viewer.onClose();
});

test("a permission taken away meanwhile is told the same way", async () => {
  const { viewer, ask } = card();
  await ask(VIEW);
  deny(BOTH[0]);
  await assert.rejects(ask({ do: "control", on: true }), { code: "not_permitted", permissions: [BOTH[0]], holder: "Terminal" });
  deny();
  viewer.onClose();
});

test("a driver that hangs is ended, and the next view starts another", async (t) => {
  const { viewer, ask, got } = card();
  await ask(VIEW);
  const starts = () => log().filter((line) => line.startsWith("start")).length;
  const before = starts();
  writeFileSync(join(folder, "hung"), "");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ping = ask({ do: "ping" });
  t.mock.timers.tick(10_000);
  t.mock.timers.reset();
  await assert.rejects(ping, { code: "driver_ended" });
  assert.ok(got.some((event) => event.stopped === "The driver ended: it no longer answers"), "the card hears so and asks again");
  rmSync(join(folder, "hung"));
  await ask(VIEW);
  assert.equal(starts(), before + 1);
  viewer.onClose();
});

test("a driver that cannot run says why", async () => {
  const { viewer, ask } = card();
  const file = process.env.PI_REMOTE_DESKTOP_DRIVER;
  globalThis[Symbol.for("pi-remote-desktop")].restart();
  writeFileSync(join(folder, "broken"), "");
  await assert.rejects(ask(VIEW), { code: "driver_ended", message: "The driver ended: 3 this computer cannot run it" });
  rmSync(join(folder, "broken"));
  // Without the right to run it, as a package packed on Windows would have it.
  process.env.PI_REMOTE_DESKTOP_DRIVER = join(folder, "driver");
  writeFileSync(process.env.PI_REMOTE_DESKTOP_DRIVER, "");
  chmodSync(process.env.PI_REMOTE_DESKTOP_DRIVER, 0o644);
  await assert.rejects(ask(VIEW), { code: "driver_ended", message: /^The driver (ended|did not start): spawn / });
  process.env.PI_REMOTE_DESKTOP_DRIVER = file;
  viewer.onClose();
});

test("a driver that is not there is said to be", async () => {
  const { viewer, ask } = card();
  const file = process.env.PI_REMOTE_DESKTOP_DRIVER;
  // The one that runs is let go first.
  globalThis[Symbol.for("pi-remote-desktop")].restart();
  process.env.PI_REMOTE_DESKTOP_DRIVER = join(folder, "nothing");
  await assert.rejects(ask(VIEW), { code: "no_driver" });
  process.env.PI_REMOTE_DESKTOP_DRIVER = file;
  await ask(VIEW);
  viewer.onClose();
  globalThis[Symbol.for("pi-remote-desktop")].restart();
});
