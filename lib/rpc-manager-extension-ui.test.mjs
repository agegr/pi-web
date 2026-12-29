import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { WebPluginHost } = await jiti.import("./web-plugins.ts");
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function setup(t, handler = async () => {}, { bus } = {}) {
  let ui;
  const errors = [];
  const inner = {
    sessionId: "extension-ui-test",
    isStreaming: false, isCompacting: false, isBashRunning: false, isIdle: true,
    sessionManager: { getCwd: () => "/tmp" },
    agent: { state: {}, abort() {} },
    abortRetry() {}, abortCompaction() {}, abortBranchSummary() {}, dispose() {},
    clearQueue: () => ({ steering: [], followUp: [] }),
    // Use the SDK's actual command dispatch and idle-agent abort paths.
    prompt: AgentSession.prototype.prompt,
    _tryExecuteExtensionCommand: AgentSession.prototype._tryExecuteExtensionCommand,
    abort: AgentSession.prototype.abort,
    waitForIdle: AgentSession.prototype.waitForIdle,
    _extensionRunner: {
      getCommand: () => ({ handler: () => handler(ui) }),
      createCommandContext: () => ({}),
      emitError: (error) => errors.push(error),
    },
    extensionRunner: {
      getRegisteredCommands: () => [{ invocationName: "choose", sourceInfo: { path: "/ext/game/index.js" } }],
    },
  };
  const wrapper = new AgentSessionWrapper(inner, bus ? { webPlugins: new WebPluginHost(bus) } : {});
  t.after(() => wrapper.destroy());
  ui = wrapper.ui.createExtensionUiContext();
  const events = [];
  wrapper.onEvent((event) => events.push(event));
  return { wrapper, ui, events, errors };
}

for (const method of ["select", "confirm", "input", "editor", "custom"]) {
  test(`Stop unwinds a command waiting on ${method} and closes its UI`, async (t) => {
    let continued = false;
    let disposed = 0;
    const { wrapper, events, errors } = setup(t, async (ui) => {
      if (method === "custom") {
        await ui.custom(() => ({ render: () => ["Choose"], dispose: () => { disposed += 1; } }));
      } else {
        await ui[method]("Choose", method === "select" ? ["A", "B"] : "Details");
      }
      continued = true;
    });
    const sending = wrapper.send({ type: "prompt", message: "/choose" });
    await nextTurn();
    const request = events.find((event) => event.method === method);
    assert.ok(request);
    assert.equal(wrapper.isRunning(), true);

    await wrapper.send({ type: "abort" });
    await sending;
    await nextTurn();
    assert.equal(continued, false);
    assert.equal(wrapper.isRunning(), false);
    assert.equal(wrapper.ui.pendingUiRequests.size, 0);
    assert.equal(wrapper.ui.pendingUiResponses.size, 0);
    assert.equal(wrapper.ui.activeCustomUis.size, 0);
    assert.equal(errors.length, 1);
    assert.match(errors[0].error, /cancelled by Stop/);
    assert.ok(events.some((event) => event.id === request.id && (event.type === "extension_ui_closed" || event.closed)));
    assert.ok(events.some((event) => event.type === "prompt_done"));
    assert.equal(disposed, method === "custom" ? 1 : 0);
    const replay = [];
    wrapper.onEvent((event) => replay.push(event))();
    assert.equal(replay.some((event) => event.id === request.id), false);

    // A later explicit command can ask again; answering still resumes it.
    const nextSending = wrapper.send({ type: "prompt", message: "/choose" });
    await nextTurn();
    const nextRequest = events.findLast((event) => event.method === method && !event.closed);
    assert.notEqual(nextRequest.id, request.id);
    if (method === "custom") wrapper.ui.closeCustomUi(nextRequest.id, "A");
    else await wrapper.send({ type: "extension_ui_response", id: nextRequest.id, value: "A", confirmed: true });
    await nextSending;
    assert.equal(continued, true);
  });
}

test("normal cancel and caller abort keep UI defaults and notify all subscribers", async (t) => {
  const { wrapper, ui, events } = setup(t);
  const pending = ui.select("Choose", ["A"]);
  const request = events.at(-1);
  await wrapper.send({ type: "extension_ui_response", id: request.id, cancelled: true });
  assert.equal(await pending, undefined);
  assert.deepEqual(events.at(-1), { type: "extension_ui_closed", id: request.id });

  const controller = new AbortController();
  const confirm = ui.confirm("Confirm", "Continue?", { signal: controller.signal });
  controller.abort();
  assert.equal(await confirm, false);
  assert.equal(wrapper.ui.pendingUiRequests.size, 0);
});

test("Stop cancels a custom UI factory that has not mounted yet", async (t) => {
  const { wrapper, ui, events } = setup(t);
  let finishFactory;
  let disposed = false;
  const pending = ui.custom(() => new Promise((resolve) => { finishFactory = resolve; }));
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await nextTurn();
  await wrapper.send({ type: "abort" });
  await rejected;
  finishFactory({ render: () => ["Late panel"], dispose: () => { disposed = true; } });
  await nextTurn();
  assert.equal(disposed, true);
  assert.equal(events.some((event) => event.method === "custom"), false);
  assert.equal(wrapper.ui.activeCustomUis.size, 0);
  await assert.rejects(ui.select("Reopen after Stop", ["A"]), { name: "AbortError" });
});

test("Stop before custom UI initialization does not invoke the factory", async (t) => {
  const { wrapper, ui } = setup(t);
  let invoked = false;
  const pending = ui.custom(() => { invoked = true; return { render: () => [] }; });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await wrapper.send({ type: "abort" });
  await rejected;
  assert.equal(invoked, false);
});

/** pi's event bus as extensions see it: in-process, synchronous. */
function createBus() {
  const handlers = new Map();
  return {
    on(channel, handler) {
      const list = handlers.get(channel) ?? [];
      list.push(handler);
      handlers.set(channel, list);
      return () => handlers.set(channel, (handlers.get(channel) ?? []).filter((item) => item !== handler));
    },
    emit(channel, data) {
      for (const handler of handlers.get(channel) ?? []) handler(data);
    },
  };
}

/** A command whose custom() claims a web card (ADR 0008), with the game's state as its props. */
function gameCommand(bus, claim) {
  const game = { moves: [] };
  const state = { game, done: undefined, continued: false, render: undefined };
  const handler = async (ui) => {
    await ui.custom((tui, _theme, _keybindings, done) => {
      state.done = done;
      state.render = () => tui.requestRender();
      bus.emit("pi-web/v1/claim-ui", {
        entry: "./web/card.ts",
        props: () => game,
        onMessage: (message) => {
          game.moves.push(message.cell);
          if (message.cell === "boom") throw new Error("bad move");
        },
        ...claim,
      });
      return { render: () => ["Board"] };
    });
    state.continued = true;
  };
  return { state, handler };
}

test("a command's card placed in the panel hands its prompt back: idle, not awaiting, Stop leaves it open", async (t) => {
  const bus = createBus();
  const { state, handler } = gameCommand(bus, { placement: "panel" });
  const { wrapper, events } = setup(t, handler, { bus });
  // The POST is answered once the card is on screen, not when it closes.
  await wrapper.send({ type: "prompt", message: "/choose" });
  const request = events.find((event) => event.method === "custom");
  assert.deepEqual(request.webCard, { placement: "panel", props: { moves: [] } });
  // Resolved as the server resolves it: a drive letter on Windows.
  assert.equal(wrapper.ui.getCustomUiCardModule(request.id).entry, resolve("/ext/game/web/card.ts"));
  assert.equal(wrapper.isRunning(), false);
  assert.equal(wrapper.isAwaitingInput(), false);
  assert.equal(events.filter((event) => event.type === "prompt_done").length, 1);

  await wrapper.send({ type: "abort" });
  await nextTurn();
  assert.equal(wrapper.ui.activeCustomUis.size, 1, "Stop stops a run, not the card");

  await wrapper.send({ type: "custom_ui_result", id: request.id });
  await nextTurn();
  assert.equal(state.continued, true);
  assert.equal(wrapper.ui.activeCustomUis.size, 0);
  assert.equal(wrapper.ui.getCustomUiCardModule(request.id), null);
  assert.equal(events.filter((event) => event.type === "prompt_done").length, 1, "one prompt_done, not a second at the end");
});

test("a card's messages reach onMessage, and each redraw sends its props", async (t) => {
  const bus = createBus();
  const { state, handler } = gameCommand(bus, { placement: "panel" });
  const { wrapper, events } = setup(t, handler, { bus });
  await wrapper.send({ type: "prompt", message: "/choose" });
  const request = events.find((event) => event.method === "custom");

  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { cell: 4 } });
  assert.deepEqual(state.game.moves, [4]);
  assert.deepEqual(events.at(-1).webCard, { placement: "panel", props: { moves: [4] } });

  // The extension's own redraw (the agent's move) sends the props too.
  state.game.moves.push(0);
  state.render();
  assert.deepEqual(events.at(-1).webCard.props, { moves: [4, 0] });

  // Too big, or not JSON: never reaches the extension.
  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { cell: "x".repeat(70_000) } });
  await wrapper.send({ type: "custom_ui_message", id: "other", message: { cell: 1 } });
  assert.deepEqual(state.game.moves, [4, 0]);

  // A handler that throws is reported, and the card stays open.
  await wrapper.send({ type: "custom_ui_message", id: request.id, message: { cell: "boom" } });
  assert.ok(events.some((event) => event.type === "extension_error" && event.event === "web_card_message"));
  assert.equal(wrapper.ui.activeCustomUis.size, 1);
  state.done();
});

test("a float card waits on the person as a panel does; a claim outside a command is ignored", async (t) => {
  const bus = createBus();
  const { handler } = gameCommand(bus, { placement: "float" });
  const { wrapper, ui, events } = setup(t, handler, { bus });

  // Outside a command (a tool call, an event handler) there is no command folder to read from.
  const outside = ui.custom(() => {
    bus.emit("pi-web/v1/claim-ui", { entry: "./web/card.ts", placement: "panel" });
    return { render: () => ["Tool"] };
  });
  await nextTurn();
  const unclaimed = events.findLast((event) => event.method === "custom" && !event.closed);
  assert.equal(unclaimed.webCard, undefined);
  wrapper.ui.closeCustomUi(unclaimed.id, undefined);
  await outside;

  const sending = wrapper.send({ type: "prompt", message: "/choose" });
  await nextTurn();
  const float = events.findLast((event) => event.method === "custom" && !event.closed);
  assert.deepEqual(float.webCard, { placement: "float", props: { moves: [] } });
  assert.equal(wrapper.isRunning(), true);
  assert.equal(wrapper.isAwaitingInput(), true);
  await wrapper.send({ type: "abort" });
  await sending;
  assert.equal(wrapper.ui.activeCustomUis.size, 0, "Stop closes it, as it closes the panel");
});

test("a custom UI says when no run waits for it: a command's own, or an overlay that leaves the keys to the editor", async (t) => {
  const open = (ui, options) => ui.custom(() => ({ render: () => ["Panel"] }), options);
  const { wrapper, ui, events } = setup(t, (commandUi) => open(commandUi));
  const inner = wrapper.inner;
  const last = async () => { await nextTurn(); return events.findLast((event) => event.method === "custom" && !event.closed); };
  const close = async (request, done) => { wrapper.ui.closeCustomUi(request.id, undefined); await done; };

  // A tool or an event handler of the run asks: the run waits.
  inner.isStreaming = true;
  let done = open(ui);
  let request = await last();
  assert.equal(request.besideRun, undefined);
  await close(request, done);
  // An overlay takes the keys, unless it says otherwise. The options may be a function, as in pi.
  done = open(ui, { overlay: true, overlayOptions: { width: 50 } });
  request = await last();
  assert.equal(request.besideRun, undefined);
  await close(request, done);
  for (const overlayOptions of [{ nonCapturing: true }, () => ({ nonCapturing: true })]) {
    done = open(ui, { overlay: true, overlayOptions });
    request = await last();
    assert.equal(request.besideRun, true);
    await close(request, done);
  }
  // It means nothing without `overlay`: the component takes the editor's place.
  done = open(ui, { overlayOptions: { nonCapturing: true } });
  request = await last();
  assert.equal(request.besideRun, undefined);
  await close(request, done);

  // A command typed during the run, then one typed while idle.
  for (const isStreaming of [true, false]) {
    inner.isStreaming = isStreaming;
    const sending = wrapper.send({ type: "prompt", message: "/choose", ...(isStreaming ? { streamingBehavior: "steer" } : {}) });
    request = await last();
    assert.equal(request.besideRun, true, `streaming: ${isStreaming}`);
    await close(request, sending);
  }
});

test("a run a command started asks for itself", async (t) => {
  // sendUserMessage() from the handler: the run's tools are called inside the command's scope.
  const { wrapper, events } = setup(t, async (ui) => {
    wrapper.inner.isStreaming = true;
    await ui.custom(() => ({ render: () => ["Question"] }));
    wrapper.inner.isStreaming = false;
  });
  const sending = wrapper.send({ type: "prompt", message: "/choose" });
  await nextTurn();
  const request = events.findLast((event) => event.method === "custom" && !event.closed);
  assert.equal(request.besideRun, undefined);
  wrapper.ui.closeCustomUi(request.id, undefined);
  await sending;
});

test("a card module outside the command's folder is not claimed", async (t) => {
  const bus = createBus();
  const { state, handler } = gameCommand(bus, { entry: "../other/card.ts", placement: "panel" });
  const { wrapper, events } = setup(t, handler, { bus });
  const sending = wrapper.send({ type: "prompt", message: "/choose" });
  await nextTurn();
  const request = events.find((event) => event.method === "custom");
  assert.equal(request.webCard, undefined);
  assert.equal(wrapper.isAwaitingInput(), true, "an unclaimed custom() waits as before");
  state.done();
  await sending;
});

test("a custom UI renders again to the columns the page's panel holds, never wider than it asked", async (t) => {
  const { wrapper, ui, events } = setup(t);
  let tui;
  const widths = [];
  const pending = ui.custom((given, _theme, _keys, done) => {
    tui = given;
    return { render: (width) => { widths.push([width, tui.terminal.columns]); return [`${width}`]; }, handleInput: () => done("ok") };
  });
  await nextTurn();
  const request = events.findLast((event) => event.method === "custom");
  assert.deepEqual(request.lines, ["92"]);

  // A phone's panel: pi's TUI clamps an overlay to its terminal, and so does the page.
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 44.7 });
  assert.deepEqual(events.at(-1).lines, ["44"]);
  assert.deepEqual(widths.at(-1), [44, 44]);
  const rendered = events.length;
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 44 });
  assert.equal(events.length, rendered);

  // A wide page leaves the asked width; nonsense and other ids change nothing.
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 200 });
  assert.deepEqual(events.at(-1).lines, ["92"]);
  const settled = events.length;
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: "40" });
  await wrapper.send({ type: "extension_ui_resize", id: "other", columns: 40 });
  assert.equal(events.length, settled);
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 1 });
  assert.deepEqual(events.at(-1).lines, ["20"]);

  await wrapper.send({ type: "extension_ui_input", id: request.id, data: "\r" });
  assert.equal(await pending, "ok");
});

test("a custom UI that asks for the whole terminal fills the page's panel, columns and rows", async (t) => {
  const { wrapper, ui, events } = setup(t);
  let tui;
  const sizes = [];
  const pending = ui.custom((given, _theme, _keys, done) => {
    tui = given;
    return {
      render: (width) => { sizes.push([width, tui.terminal.columns, tui.terminal.rows]); return [`${width}x${tui.terminal.rows}`]; },
      handleInput: () => done("ok"),
    };
  }, { overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%", margin: 0 } });
  await nextTurn();
  const request = events.findLast((event) => event.method === "custom");
  // Until the page says what it holds, the usual size; the page learns it asked for the area.
  assert.equal(request.fullscreen, true);
  assert.deepEqual(request.lines, ["92x40"]);

  // A wide, tall page: more than a panel's 140 columns, and the rows it holds.
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 230, rows: 52.9 });
  assert.deepEqual(events.at(-1).lines, ["230x52"]);
  assert.deepEqual(sizes.at(-1), [230, 230, 52]);
  assert.equal(events.at(-1).fullscreen, true);

  // The same report draws nothing again; the rows alone redraw.
  let rendered = events.length;
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 230, rows: 52 });
  assert.equal(events.length, rendered);
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 230, rows: 30 });
  assert.deepEqual(events.at(-1).lines, ["230x30"]);

  // A report without rows keeps the last ones; nonsense changes nothing; the sizes are bounded.
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 100 });
  assert.deepEqual(events.at(-1).lines, ["100x30"]);
  rendered = events.length;
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 100, rows: "20" });
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 100, rows: Number.NaN });
  assert.equal(events.length, rendered);
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 5000, rows: 5000 });
  assert.deepEqual(events.at(-1).lines, ["400x200"]);
  await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 1, rows: 1 });
  assert.deepEqual(events.at(-1).lines, ["20x6"]);

  await wrapper.send({ type: "extension_ui_input", id: request.id, data: "\r" });
  assert.equal(await pending, "ok");
});

test("only an overlay that takes the keys and asks for all of the terminal is fullscreen", async (t) => {
  const { wrapper, ui, events } = setup(t);
  const cases = [
    [{ overlay: true, overlayOptions: { width: "100%", maxHeight: "100%" } }, true],
    // The options may be a function, as in pi.
    [{ overlay: true, overlayOptions: () => ({ width: "100%", maxHeight: "100%" }) }, true],
    [{ overlay: true, overlayOptions: { width: "100%" } }, false],
    [{ overlay: true, overlayOptions: { maxHeight: "100%" } }, false],
    [{ overlay: true, overlayOptions: { width: "75%", maxHeight: "95%" } }, false],
    [{ overlay: true, overlayOptions: { width: 140, maxHeight: "100%" } }, false],
    [{ overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", nonCapturing: true } }, false],
    // Without `overlay` the component takes the editor's place in pi's TUI.
    [{ overlayOptions: { width: "100%", maxHeight: "100%" } }, false],
    [undefined, false],
  ];
  for (const [options, expected] of cases) {
    const pending = ui.custom((tui) => ({ render: () => [`${tui.terminal.rows}`] }), options);
    await nextTurn();
    const request = events.findLast((event) => event.method === "custom" && !event.closed);
    assert.equal(request.fullscreen, expected ? true : undefined, JSON.stringify(options));
    // Rows are told to a fullscreen UI only: a panel as tall as its lines has no size.
    await wrapper.send({ type: "extension_ui_resize", id: request.id, columns: 100, rows: 25 });
    assert.deepEqual(events.at(-1).lines, [expected ? "25" : "40"], JSON.stringify(options));
    wrapper.ui.closeCustomUi(request.id, undefined);
    await pending;
  }
});
