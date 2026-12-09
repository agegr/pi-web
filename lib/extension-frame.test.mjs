import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const { createGitBranchSource, ExtensionFrameSlot } = await jiti.import("./extension-frame.ts");

function makeInner(overrides = {}) {
  return {
    sessionId: "frame-test-session",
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
    sessionManager: { getCwd: () => process.cwd(), getEntries: () => [] },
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

const frameEvents = (events, type) => events.filter((event) => event.type === type);
const state = (wrapper) => wrapper.send({ type: "get_state" });

/** Waits until `read()` is truthy: the drawing after a change is deferred. */
async function until(read, message) {
  const deadline = Date.now() + 2000;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a custom footer's lines reach the page and the session state", async () => {
  const { context, events, wrapper } = createContext();
  let received;

  context.setFooter((tui, theme, footerData) => {
    received = { tui, theme, footerData };
    return { render: (width) => [`footer ${width}`] };
  });

  assert.deepEqual(frameEvents(events, "extension_footer"), [{ type: "extension_footer", lines: ["footer 92"] }]);
  assert.equal(received.tui.terminal.columns, 92);
  assert.equal(received.theme, context.theme);
  assert.equal(typeof received.footerData.getGitBranch, "function");
  assert.equal(typeof received.footerData.onBranchChange(() => {}), "function");
  assert.equal(received.footerData.getAvailableProviderCount(), 0);
  assert.deepEqual((await state(wrapper)).extensionFooter, ["footer 92"]);
  assert.equal((await state(wrapper)).extensionHeader, null);

  context.setFooter(undefined);
  assert.deepEqual(frameEvents(events, "extension_footer").at(-1), { type: "extension_footer", lines: null });
  assert.equal((await state(wrapper)).extensionFooter, null);
  wrapper.destroy();
});

test("a custom header gets the tui and the theme, and nothing else", async () => {
  const { context, events, wrapper } = createContext();
  let argumentCount;

  context.setHeader((...args) => {
    argumentCount = args.length;
    return { render: () => ["one", "two"] };
  });

  assert.equal(argumentCount, 2);
  assert.deepEqual(frameEvents(events, "extension_header"), [{ type: "extension_header", lines: ["one", "two"] }]);
  assert.deepEqual((await state(wrapper)).extensionHeader, ["one", "two"]);
  assert.deepEqual(frameEvents(events, "extension_footer"), []);
  wrapper.destroy();
});

test("the footer reads the live statuses and is drawn again when one changes", async () => {
  const { context, events, wrapper } = createContext();

  context.setStatus("b", "second");
  context.setFooter((_tui, _theme, footerData) => ({
    render: () => [Array.from(footerData.getExtensionStatuses().values()).join(" | ")],
  }));
  assert.deepEqual(frameEvents(events, "extension_footer").at(-1).lines, ["second"]);

  context.setStatus("a", "first");
  await until(
    () => frameEvents(events, "extension_footer").at(-1).lines[0] === "second | first",
    "The footer was not drawn again after a status changed",
  );
  wrapper.destroy();
});

test("a footer is drawn again after a session event and when it asks to be", async () => {
  let listener;
  const { context, events, wrapper } = createContext({
    subscribe: (handler) => {
      listener = handler;
      return () => {};
    },
  });
  wrapper.start();
  let text = "one";
  let tui;

  context.setFooter((receivedTui) => {
    tui = receivedTui;
    return { render: () => [text] };
  });
  const count = () => frameEvents(events, "extension_footer").length;
  assert.equal(count(), 1);

  text = "two";
  listener({ type: "turn_end" });
  await until(() => count() === 2, "A session event did not draw the footer again");
  assert.deepEqual(frameEvents(events, "extension_footer").at(-1).lines, ["two"]);

  // Unchanged lines are not sent again.
  listener({ type: "turn_end" });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(count(), 2);

  text = "three";
  tui.requestRender();
  await until(() => count() === 3, "requestRender() did not draw the footer again");
  wrapper.destroy();
});

test("a footer that throws goes away with an extension error", async () => {
  const { context, events, wrapper } = createContext();

  context.setFooter(() => ({ render: () => ["fine"] }));
  context.setFooter(() => {
    throw new Error("no footer today");
  });

  assert.deepEqual(frameEvents(events, "extension_footer").at(-1), { type: "extension_footer", lines: null });
  assert.deepEqual(frameEvents(events, "extension_error").at(-1), {
    type: "extension_error",
    extensionPath: "extension-ui:setFooter",
    event: "setFooter",
    error: "no footer today",
  });

  context.setHeader(() => ({ render: () => "not lines" }));
  assert.equal(frameEvents(events, "extension_error").at(-1).event, "setHeader");
  assert.equal((await state(wrapper)).extensionHeader, null);
  wrapper.destroy();
});

test("replacing, reloading and closing dispose the component", async () => {
  const { context, events, wrapper } = createContext();
  const disposed = [];
  const footer = (name) => () => ({ render: () => [name], dispose: () => disposed.push(name) });

  context.setFooter(footer("first"));
  context.setFooter(footer("second"));
  assert.deepEqual(disposed, ["first"]);

  context.setHeader(footer("header"));
  await wrapper.send({ type: "reload" });
  assert.deepEqual(disposed, ["first", "second", "header"]);
  assert.deepEqual(frameEvents(events, "extension_footer").at(-1), { type: "extension_footer", lines: null });
  assert.deepEqual(frameEvents(events, "extension_header").at(-1), { type: "extension_header", lines: null });

  context.setFooter(footer("third"));
  const sent = frameEvents(events, "extension_footer").length;
  wrapper.destroy();
  assert.deepEqual(disposed, ["first", "second", "header", "third"]);
  // A closing session tells no page, and takes no component any more.
  assert.equal(frameEvents(events, "extension_footer").length, sent);
  context.setFooter(footer("late"));
  assert.equal(frameEvents(events, "extension_footer").length, sent);
});

test("a factory that sets the frame again keeps only the newer component", () => {
  const lines = [];
  const disposed = [];
  const slot = new ExtensionFrameSlot({
    onLines: (value) => lines.push(value),
    onError: (error) => assert.fail(error),
    requestRender: () => {},
  });

  slot.set(() => {
    slot.set(() => ({ render: () => ["inner"] }));
    return { render: () => ["outer"], dispose: () => disposed.push("outer") };
  });

  assert.deepEqual(lines, [["inner"]]);
  assert.deepEqual(slot.getLines(), ["inner"]);
  assert.deepEqual(disposed, ["outer"]);
});

test("the SDK still ships the class a footer reads the git branch through", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pi-web-footer-branch-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "footer-branch", directory]);
    const source = await createGitBranchSource(directory);
    assert.ok(source, "dist/core/footer-data-provider.js no longer exports FooterDataProvider");
    try {
      assert.equal(source.getGitBranch(), "footer-branch");
      assert.equal(typeof source.onBranchChange(() => {}), "function");
    } finally {
      source.dispose();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
