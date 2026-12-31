// When the card asks for the pictures again, without a browser: its session against answers given here.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { ScreenSession } = await jiti.import("../web/session.ts");
const { Decoder, encodeJson, KIND, parseJson } = await jiti.import("../frames.ts");

globalThis.document = Object.assign(new EventTarget(), { hidden: false });
globalThis.VideoDecoder = class { static isConfigSupported = async (config) => ({ supported: true, config }); };
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve)); };

/** A session whose every view is refused with `problem`, and the seconds at which it asked for one. */
async function refused(t, problem) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const asked = [];
  let now = 0;
  let host;
  const decoder = new Decoder(({ id, body }) => {
    if (parseJson(body).do !== "view") return;
    asked.push(now);
    queueMicrotask(() => host.onMessage(encodeJson(KIND.failure, id, problem)));
  });
  const session = new ScreenSession(
    (handlers) => {
      host = handlers;
      queueMicrotask(() => handlers.onOpen());
      return { send: (bytes) => { decoder.push(bytes); return true; }, close() {} };
    },
    { width: 0, height: 0 },
    () => ({ width: 100, height: 100 }),
    () => {},
    () => {},
    { forget() {}, mute() {}, play() {} },
  );
  t.after(() => { session.stop(); mock.timers.reset(); });
  session.start();
  await settle();
  const pass = async (seconds) => {
    for (const end = now + seconds; now < end;) {
      now += 1;
      mock.timers.tick(1000);
      await settle();
    }
  };
  return { session, asked, pass };
}

test("a missing permission stands until the person asks again", async (t) => {
  const { session, asked, pass } = await refused(t, { code: "not_permitted", message: "no", permissions: ["Accessibility"] });
  await pass(60);
  assert.deepEqual(asked, [0]);
  assert.equal(session.state.problem?.code, "not_permitted");
  void session.view();
  await settle();
  await pass(60);
  assert.deepEqual(asked, [0, 60]);
});

test("a failure that may pass is asked about again by itself", async (t) => {
  const { session, asked, pass } = await refused(t, { code: "failed", message: "no" });
  await pass(20);
  assert.ok(asked.length > 3, `asked at ${asked}`);
  assert.equal(session.state.problem, undefined);
  assert.equal(session.state.why, "no");
});

test("a locked screen is asked about every five seconds", async (t) => {
  const { asked, pass } = await refused(t, { code: "locked", message: "no" });
  await pass(16);
  assert.deepEqual(asked, [0, 5, 10, 15]);
});
