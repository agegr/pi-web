import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { extensionUiTheme } = await jiti.import("./extension-ui-theme.ts");

/** pi's entry reads beside `getEntries()`, over whatever this fake's `getEntries()` returns. */
const entryReads = {
  getEntryCount() { return this.getEntries().length; },
  getLeafEntry() { return this.getEntries().at(-1); },
  getEntry(id) { return this.getEntries().find((entry) => entry.id === id); },
};

function makeInner(overrides = {}) {
  return {
    sessionId: "widget-test-session",
    sessionFile: undefined,
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    model: undefined,
    modelRuntime: {
      getModel: () => undefined,
      refresh: async () => {},
    },
    sessionManager: { getCwd: () => process.cwd(), getEntries: () => [], ...entryReads },
    settingsManager: { setProjectTrusted: () => {}, getDefaultTools: () => undefined },
    agent: { state: {} },
    extensionRunner: {
      getRegisteredCommands: () => [],
      setUIContext: () => {},
      emit: async () => {},
    },
    promptTemplates: [],
    resourceLoader: { getSkills: () => ({ skills: [] }) },
    subscribe: () => () => {},
    getContextUsage: () => null,
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    getActiveToolNames: () => ["read", "bash", "edit", "write"],
    getAllTools: () => [],
    setActiveToolsByName: () => {},
    pendingMessageCount: 0,
    dispose: () => {},
    reload: async () => {},
    ...overrides,
  };
}

function createContext(overrides = {}) {
  const events = [];
  const wrapper = new AgentSessionWrapper(makeInner(overrides));
  wrapper.onEvent((event) => events.push(event));
  const context = wrapper.ui.createExtensionUiContext();
  return { context, events, wrapper };
}

function widgetEvents(events) {
  return events.filter((event) => event.type === "extension_ui_request" && event.method === "setWidget");
}

function snapshot(wrapper) {
  return wrapper.send({ type: "get_state" }).then((state) => state.extensionWidgets);
}

test("keeps array widgets compatible while maintaining the state snapshot", async () => {
  const { context, events, wrapper } = createContext();

  context.setWidget("array", ["one"], { placement: "belowEditor" });
  assert.deepEqual(widgetEvents(events).at(-1), {
    type: "extension_ui_request",
    id: widgetEvents(events).at(-1).id,
    method: "setWidget",
    widgetKey: "array",
    widgetLines: ["one"],
    widgetPlacement: "belowEditor",
  });
  assert.deepEqual(await snapshot(wrapper), [{ key: "array", lines: ["one"], placement: "belowEditor" }]);

  const eventCount = widgetEvents(events).length;
  context.setWidget("array", ["two"]);
  assert.equal(widgetEvents(events).length, eventCount + 1);
  assert.equal(widgetEvents(events).at(-1).widgetLines[0], "two");
  assert.equal(widgetEvents(events).at(-1).widgetPlacement, undefined);
  assert.deepEqual(await snapshot(wrapper), [{ key: "array", lines: ["two"], placement: "aboveEditor" }]);
  wrapper.destroy();
});

// pi-subagents and rpiv-todo cut their widget short until pi's expand key is pressed, and the
// page has no such key: an open widget shows all of it (#2645).
test("a widget that follows the tools-expanded state draws its whole list", async () => {
  const { context, wrapper } = createContext();
  const tasks = ["one", "two", "three", "four"];
  context.setWidget("todo", () => ({
    render: () => context.getToolsExpanded() ? tasks : [...tasks.slice(0, 2), "+2 more (ctrl+o)"],
  }));
  assert.deepEqual((await snapshot(wrapper))[0].lines, tasks);
  context.setToolsExpanded(false);
  assert.equal(context.getToolsExpanded(), true, "nothing on the page could expand it again");
  wrapper.destroy();
});

test("renders a factory widget immediately with the fixed headless facade", async () => {
  const { context, events, wrapper } = createContext();
  let tui;
  let theme;
  const widths = [];

  context.setWidget("factory", (receivedTui, receivedTheme) => {
    tui = receivedTui;
    theme = receivedTheme;
    return {
      render(width) {
        widths.push(width);
        return [`${width}:${tui.terminal.columns}`];
      },
    };
  }, { placement: "belowEditor" });

  const event = widgetEvents(events).at(-1);
  assert.equal(tui.terminal.columns, 92);
  assert.equal(tui.terminal.kittyProtocolActive, false);
  assert.ok(theme);
  assert.equal(context.theme, theme);
  // The theme every extension UI gets: pi's palette theme (lib/extension-ui-theme.ts).
  assert.equal(theme, extensionUiTheme());
  assert.deepEqual(widths, [92]);
  assert.deepEqual(event.widgetLines, ["92:92"]);
  assert.equal(event.widgetPlacement, "belowEditor");
  assert.deepEqual(await snapshot(wrapper), [{ key: "factory", lines: ["92:92"], placement: "belowEditor" }]);
  wrapper.destroy();
});

test("requestRender replaces the browser event and server snapshot", async () => {
  const { context, events, wrapper } = createContext();
  let tui;
  let value = "first";
  context.setWidget("refreshable", (receivedTui) => {
    tui = receivedTui;
    return { render: () => [value] };
  });

  const before = widgetEvents(events).length;
  value = "second";
  tui.requestRender();
  assert.equal(widgetEvents(events).length, before + 1);
  assert.deepEqual(widgetEvents(events).at(-1).widgetLines, ["second"]);
  assert.deepEqual(await snapshot(wrapper), [{ key: "refreshable", lines: ["second"], placement: "aboveEditor" }]);
  wrapper.destroy();
});

test("clearing and replacing widgets disposes components and invalidates old callbacks", () => {
  const { context, events, wrapper } = createContext();
  let oldTui;
  let oldDisposed = 0;
  context.setWidget("shared", (tui) => {
    oldTui = tui;
    return { render: () => ["old"], dispose: () => { oldDisposed += 1; } };
  });
  const beforeReplace = widgetEvents(events).length;

  context.setWidget("shared", ["array"]);
  assert.equal(oldDisposed, 1);
  assert.deepEqual(widgetEvents(events).at(-1).widgetLines, ["array"]);
  const afterReplace = widgetEvents(events).length;
  oldTui.requestRender();
  assert.equal(widgetEvents(events).length, afterReplace);

  let newTui;
  let newDisposed = 0;
  context.setWidget("shared", (tui) => {
    newTui = tui;
    return { render: () => ["new"], dispose: () => { newDisposed += 1; } };
  });
  const afterFactoryReplace = widgetEvents(events).length;
  oldTui.requestRender();
  assert.equal(widgetEvents(events).length, afterFactoryReplace);

  context.setWidget("shared", undefined);
  assert.equal(newDisposed, 1);
  const afterClear = widgetEvents(events).length;
  newTui.requestRender();
  assert.equal(widgetEvents(events).length, afterClear);
  assert.equal(widgetEvents(events).at(-1).widgetLines, undefined);
  assert.ok(beforeReplace < afterReplace);
  wrapper.destroy();
});

test("isolates factory and render failures with a clear and extension_error", async () => {
  const { context, events, wrapper } = createContext();
  context.setWidget("factory-error", () => {
    throw new Error("factory failed");
  });
  assert.equal(widgetEvents(events).at(-1).widgetLines, undefined);
  assert.equal(events.at(-1).type, "extension_error");
  assert.match(events.at(-1).error, /factory failed/);
  assert.deepEqual(await snapshot(wrapper), []);

  context.setWidget("factory-error", () => ({ render: () => ["recovered"] }));
  assert.deepEqual(await snapshot(wrapper), [{ key: "factory-error", lines: ["recovered"], placement: "aboveEditor" }]);
  context.setWidget("factory-error", undefined);

  context.setWidget("invalid-component", () => ({
    dispose: () => { throw new Error("dispose failed"); },
  }));
  assert.equal(widgetEvents(events).at(-1).widgetLines, undefined);
  assert.match(events.at(-1).error, /render\(width\)/);
  assert.deepEqual(await snapshot(wrapper), []);

  let disposed = 0;
  context.setWidget("render-error", () => ({
    render: () => { throw new Error("render failed"); },
    dispose: () => { disposed += 1; },
  }));
  assert.equal(disposed, 1);
  assert.equal(widgetEvents(events).at(-1).widgetLines, undefined);
  assert.match(events.at(-1).error, /render failed/);
  assert.deepEqual(await snapshot(wrapper), []);

  context.setWidget("invalid-lines", () => ({ render: () => ["ok", 7] }));
  assert.equal(widgetEvents(events).at(-1).widgetLines, undefined);
  assert.match(events.at(-1).error, /string\[\]/);
  assert.deepEqual(await snapshot(wrapper), []);

  let tui;
  let shouldThrow = false;
  context.setWidget("late-render", (receivedTui) => {
    tui = receivedTui;
    return {
      render: () => {
        if (shouldThrow) throw new Error("late render failed");
        return ["live"];
      },
    };
  });
  shouldThrow = true;
  tui.requestRender();
  assert.equal(widgetEvents(events).at(-1).widgetLines, undefined);
  assert.match(events.at(-1).error, /late render failed/);
  assert.deepEqual(await snapshot(wrapper), []);
  wrapper.destroy();
});

test("reload and destroy dispose factory components and invalidate callbacks", async () => {
  const reloads = [];
  const { context, events, wrapper } = createContext({
    reload: async (options) => {
      reloads.push(options);
    },
  });
  let tui;
  let disposed = 0;
  context.setWidget("lifecycle", (receivedTui) => {
    tui = receivedTui;
    return { render: () => ["live"], dispose: () => { disposed += 1; } };
  });

  await wrapper.send({ type: "reload" });
  assert.equal(disposed, 1);
  assert.equal(reloads.length, 1);
  assert.deepEqual(await snapshot(wrapper), []);
  const afterReload = widgetEvents(events).length;
  tui.requestRender();
  assert.equal(widgetEvents(events).length, afterReload);

  let replacementTui;
  context.setWidget("lifecycle", (receivedTui) => {
    replacementTui = receivedTui;
    return { render: () => ["replacement"], dispose: () => { disposed += 1; } };
  });
  wrapper.destroy();
  assert.equal(disposed, 2);
  const afterDestroy = widgetEvents(events).length;
  replacementTui.requestRender();
  assert.equal(widgetEvents(events).length, afterDestroy);
});

test("command-context reload also clears factory widgets", async () => {
  const { context, wrapper } = createContext();
  let disposed = 0;
  context.setWidget("command-reload", () => ({
    render: () => ["live"],
    dispose: () => { disposed += 1; },
  }));

  await wrapper.createExtensionCommandContextActions().reload();
  assert.equal(disposed, 1);
  assert.deepEqual(await snapshot(wrapper), []);
  wrapper.destroy();
});

test("reload is refused while a turn runs, since it would invalidate that turn's extension ctx", async () => {
  let reloads = 0;
  const { wrapper } = createContext({ isStreaming: true, reload: async () => { reloads += 1; } });
  try {
    await assert.rejects(wrapper.send({ type: "reload" }), /Wait for the current response to finish before reloading/);
    assert.equal(reloads, 0);
  } finally {
    wrapper.destroy();
  }
});

test("an extension command's ctx.reload() reloads from inside its own prompt", async () => {
  let reloads = 0;
  let commandError;
  let wrapper;
  ({ wrapper } = createContext({
    reload: async () => { reloads += 1; },
    // pi runs an extension command inside prompt(), before any agent run.
    prompt: async (_text, options) => {
      options?.preflightResult?.();
      try {
        await wrapper.createExtensionCommandContextActions().reload();
      } catch (error) {
        commandError = error;
      }
    },
  }));
  try {
    await wrapper.send({ type: "prompt", message: "/reload-command" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(commandError, undefined);
    assert.equal(reloads, 1);
  } finally {
    wrapper.destroy();
  }
});

test("ctx.reload() during a streaming turn warns as pi does and leaves the turn alone", async () => {
  let reloads = 0;
  const { events, wrapper } = createContext({ isStreaming: true, reload: async () => { reloads += 1; } });
  try {
    await wrapper.createExtensionCommandContextActions().reload();
    assert.equal(reloads, 0);
    const warning = events.find((event) => event.type === "extension_ui_request" && event.method === "notify");
    assert.equal(warning?.notifyType, "warning");
    assert.match(warning?.message ?? "", /Wait for the current response to finish before reloading/);
  } finally {
    wrapper.destroy();
  }
});

test("dispose-time reentrant updates remain authoritative", async () => {
  const { context, events, wrapper } = createContext();
  let replacementTui;

  context.setWidget("reentrant", () => ({
    render: () => ["old"],
    dispose: () => {
      context.setWidget("reentrant", (tui) => {
        replacementTui = tui;
        return { render: () => ["replacement"] };
      });
    },
  }));

  context.setWidget("reentrant", ["outer"]);
  assert.deepEqual(await snapshot(wrapper), [{
    key: "reentrant",
    lines: ["replacement"],
    placement: "aboveEditor",
  }]);

  const beforeRefresh = widgetEvents(events).length;
  replacementTui.requestRender();
  assert.equal(widgetEvents(events).length, beforeRefresh + 1);
  assert.deepEqual(widgetEvents(events).at(-1).widgetLines, ["replacement"]);
  context.setWidget("reentrant", undefined);
  wrapper.destroy();
});

test("render failure does not clear a dispose-time recovery widget", async () => {
  const { context, wrapper } = createContext();

  context.setWidget("render-recovery", () => ({
    render: () => { throw new Error("render failed"); },
    dispose: () => context.setWidget("render-recovery", ["recovered"]),
  }));

  assert.deepEqual(await snapshot(wrapper), [{
    key: "render-recovery",
    lines: ["recovered"],
    placement: "aboveEditor",
  }]);
  wrapper.destroy();
});

test("ignores factory registrations after the wrapper is destroyed", () => {
  const { context, events, wrapper } = createContext();
  let factoryCalls = 0;

  wrapper.destroy();
  const before = events.length;
  context.setWidget("late", () => {
    factoryCalls += 1;
    return { render: () => ["late"] };
  });

  assert.equal(factoryCalls, 0);
  assert.equal(events.length, before);
});

test("reload ignores widget registrations triggered by component disposal", async () => {
  const { context, wrapper } = createContext();

  context.setWidget("reload-source", () => ({
    render: () => ["live"],
    dispose: () => context.setWidget("reload-stale", () => ({ render: () => ["stale"] })),
  }));

  await wrapper.send({ type: "reload" });
  assert.deepEqual(await snapshot(wrapper), []);
  wrapper.destroy();
});

test("custom() and widget factories that keep state on the terminal, write to it or save the cursor open", async () => {
  const { context, events, wrapper } = createContext();
  const key = Symbol.for("gentle-pi.experimental-sidebar.state");
  // gentle-pi: a widget keeps its sidebar state on tui.terminal.
  context.setWidget("sidebar", (tui) => {
    const state = (tui.terminal[key] ??= { parts: 0 });
    state.parts += 1;
    return { render: () => [`parts:${state.parts}`] };
  });
  // pi-permission-system writes a notification; pi-goal-x saves and hides the cursor.
  let shown;
  let restored;
  const opened = context.custom((tui, _theme, _keybindings, done) => {
    tui.terminal.write("\u0007");
    shown = tui.getShowHardwareCursor();
    tui.setShowHardwareCursor(false);
    return {
      render: () => ["dialog"],
      handleInput: () => done("ok"),
      dispose: () => { tui.setShowHardwareCursor(shown); restored = tui.getShowHardwareCursor(); },
    };
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.find((event) => event.type === "extension_error"), undefined);
  assert.deepEqual(widgetEvents(events).at(-1).widgetLines, ["parts:1"]);
  const request = events.find((event) => event.type === "extension_ui_request" && event.method === "custom");
  assert.deepEqual(request.lines, ["dialog"]);
  await wrapper.send({ type: "extension_ui_input", id: request.id, data: "\r" });
  assert.equal(await opened, "ok");
  assert.equal(restored, false);
  wrapper.destroy();
});

test("a custom() factory that hands the terminal over fails by name before it spawns", async () => {
  const { NO_TERMINAL_HANDOVER } = await jiti.import("./custom-ui-terminal.ts");
  const { context, events, wrapper } = createContext();
  let spawned = false;
  // pi's interactive-shell example: stop the TUI, run the child on the terminal, start it again.
  const result = await context.custom((tui, _theme, _keybindings, done) => {
    tui.stop();
    spawned = true;
    tui.start();
    done(0);
    return { render: () => [] };
  });
  assert.equal(result, undefined);
  assert.equal(spawned, false);
  const error = events.find((event) => event.type === "extension_error");
  assert.equal(error?.error, NO_TERMINAL_HANDOVER);
  wrapper.destroy();
});
