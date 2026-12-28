import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

// What the page hands an extension's custom UI reaches it in the order it was given, on a link
// where requests overtake each other: the page's hook on one end, the session's wrapper on the other.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useExtensionUi } = await createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } })
  .import("./useExtensionUi.ts");
const serverJiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { AgentSessionWrapper } = await serverJiti.import("../lib/rpc-manager.ts");
const { WebPluginHost } = await serverJiti.import("../lib/web-plugins.ts");

const DOWN = "\x1b[B";
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function setup(t) {
  let runCommand;
  const bus = new EventEmitter();
  const wrapper = new AgentSessionWrapper({
    sessionId: "s1",
    isStreaming: false, isCompacting: false, isBashRunning: false, isIdle: true,
    sessionManager: { getCwd: () => "/tmp" },
    agent: { state: {}, abort() {} },
    abortRetry() {}, abortCompaction() {}, abortBranchSummary() {}, dispose() {},
    clearQueue: () => ({ steering: [], followUp: [] }),
    // The SDK's own dispatch of the extension command `/card`.
    prompt: AgentSession.prototype.prompt,
    _tryExecuteExtensionCommand: AgentSession.prototype._tryExecuteExtensionCommand,
    _extensionRunner: {
      getCommand: () => ({ handler: () => runCommand() }),
      createCommandContext: () => ({}),
      emitError() {},
    },
    extensionRunner: {
      getRegisteredCommands: () => [{ invocationName: "card", sourceInfo: { path: "/ext/card/index.js" } }],
    },
  }, {
    webPlugins: new WebPluginHost({
      on: (channel, handler) => { bus.on(channel, handler); return () => bus.off(channel, handler); },
      emit: (channel, data) => { bus.emit(channel, data); },
    }),
  });
  t.after(() => wrapper.destroy());
  const events = [];
  wrapper.onEvent((event) => events.push(event));
  const extensionUi = wrapper.ui.createExtensionUiContext();

  const page = renderHook(useExtensionUi, { sessionIdRef: { current: "s1" }, addNotice() {} }).result;
  const logged = t.mock.method(console, "error", () => {}).mock;
  /** Requests the page reports as failed; Node 22 logs a warning of its own there (MockTimers). */
  const failures = () => logged.calls.filter((call) => String(call.arguments[0]).startsWith("Failed")).length;

  const onTheWay = [];
  t.mock.method(globalThis, "fetch", (_url, { body, signal }) => new Promise((resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
    onTheWay.push({ command: JSON.parse(body), resolve, reject });
  }));
  /** The server gets what is on the way, the request sent last first, until nothing is. */
  const deliver = async () => {
    while (onTheWay.length > 0) {
      for (const { command, resolve } of onTheWay.splice(0).reverse()) {
        const data = await wrapper.send(command);
        resolve({ ok: true, status: 200, json: async () => ({ success: true, data }) });
      }
      await nextTurn();
    }
  };
  /** The oldest request on the way is lost. */
  const loseOne = async () => {
    onTheWay.shift().reject(new TypeError("Failed to fetch"));
    await nextTurn();
  };

  /** Opens a panel that notes each input its component is handed and closes on Enter. */
  const openPanel = async () => {
    const keys = [];
    const closed = extensionUi.custom((_tui, _theme, _keybindings, done) => ({
      render: () => ["Panel"],
      handleInput(data) {
        keys.push(data);
        if (data === "\r") done(keys.join(""));
      },
    }));
    await nextTurn();
    const request = events.findLast((event) => event.method === "custom" && !event.closed);
    const type = (...typed) => { for (const key of typed) void page.sendExtensionCustomInput(request, key); };
    return { keys, closed, type, request };
  };
  /** Runs a command whose panel a web card draws (ADR 0008), and notes the card's messages. */
  const openCard = async () => {
    const messages = [];
    const closed = new Promise((resolve) => {
      runCommand = async () => resolve(await extensionUi.custom(() => {
        bus.emit("pi-web/v1/claim-ui", { entry: "./card.js", onMessage: (message) => messages.push(message) });
        return { render: () => ["Card"] };
      }));
    });
    void wrapper.send({ type: "prompt", message: "/card" });
    await nextTurn();
    return { messages, closed, request: events.findLast((event) => event.method === "custom" && !event.closed) };
  };
  return { wrapper, page, events, failures, onTheWay, deliver, loseOne, openPanel, openCard };
}

test("keys whose requests overtake each other reach the panel as typed, each on its own", async (t) => {
  const { failures, deliver, openPanel } = setup(t);
  const { keys, type } = await openPanel();
  type("a", DOWN, DOWN, "b", "c");
  await deliver();
  // pi's components match the whole input against a key: two arrows in one string are neither.
  assert.deepEqual(keys, ["a", DOWN, DOWN, "b", "c"]);
  type("d", "e", "f");
  await deliver();
  assert.deepEqual(keys, ["a", DOWN, DOWN, "b", "c", "d", "e", "f"]);
  assert.equal(failures(), 0);
});

test("a lost request takes only its own keys; the later ones still arrive as typed", async (t) => {
  const { failures, deliver, loseOne, openPanel } = setup(t);
  const { keys, type } = await openPanel();
  type("a", "b", "c");
  await loseOne();
  assert.equal(failures(), 1);
  type("d", "e");
  await deliver();
  // Not sent again: a request that failed here may still have reached the server.
  assert.deepEqual(keys, ["b", "c", "d", "e"]);
});

test("a request that is never answered lets the later keys go after a while", async (t) => {
  const { failures, onTheWay, deliver, openPanel } = setup(t);
  const { keys, type } = await openPanel();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  type("a", "b", "c");
  onTheWay.length = 0;
  t.mock.timers.tick(15_000);
  await nextTurn();
  await deliver();
  assert.deepEqual(keys, ["b", "c"]);
  assert.equal(failures(), 1);
});

test("a panel that closes with keys on the way drops them, and the next panel gets its own", async (t) => {
  const { wrapper, events, failures, onTheWay, deliver, openPanel } = setup(t);
  const first = await openPanel();
  first.type("a", "\r", "x", "y");
  await deliver();
  assert.equal(await first.closed, "a\r");
  assert.deepEqual(first.keys, ["a", "\r"]);

  // Typed before the page heard that the panel closed.
  first.type("z", "z");
  const second = await openPanel();
  second.type("b", "c");
  await deliver();
  assert.deepEqual(second.keys, ["b", "c"]);
  assert.deepEqual(first.keys, ["a", "\r"]);
  assert.equal(onTheWay.length, 0);
  assert.equal(failures(), 0);
  assert.equal(events.some((event) => event.type === "extension_error"), false);
  assert.equal(wrapper.ui.activeCustomUis.size, 1);
});

test("a web card's messages arrive in order, and before the answer that closes it", async (t) => {
  const { wrapper, page, failures, deliver, openCard } = setup(t);
  const { messages, closed, request } = await openCard();
  for (const text of ["h", "hi", ["hi", "!"]]) page.messageWebCard(request.id, text);
  page.answerWebCard(request.id, "sent");
  await deliver();
  assert.deepEqual(messages, ["h", "hi", ["hi", "!"]]);
  assert.equal(await closed, "sent");
  assert.equal(wrapper.ui.activeCustomUis.size, 0);
  assert.equal(failures(), 0);
});
