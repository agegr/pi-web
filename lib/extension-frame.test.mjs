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
const { createGitBranchSource, ExtensionFrameSlot, prepareGitBranchSource } = await jiti.import("./extension-frame.ts");
const { isBlankAnsiLine } = await jiti.import("./ansi.ts");
const { createAgentEventStream } = await jiti.import("./agent-event-stream.ts");

/** pi's entry reads beside `getEntries()`, over whatever this fake's `getEntries()` returns. */
const entryReads = {
  getEntryCount() { return this.getEntries().length; },
  getLeafEntry() { return this.getEntries().at(-1); },
  getEntry(id) { return this.getEntries().find((entry) => entry.id === id); },
};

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

function gitDirectory(branch) {
  const directory = mkdtempSync(join(tmpdir(), "pi-web-footer-branch-"));
  execFileSync("git", ["init", "-q", "-b", branch, directory]);
  return directory;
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

test("a footer renders again at the columns the page's footer holds, and the header keeps 92", async () => {
  const { context, events, wrapper } = createContext();
  context.setFooter((tui) => ({ render: (width) => [`footer ${width} ${tui.terminal.columns}`] }));
  context.setHeader(() => ({ render: (width) => [`header ${width}`] }));
  const footerLines = () => frameEvents(events, "extension_footer").at(-1).lines;
  const footerCount = () => frameEvents(events, "extension_footer").length;
  assert.deepEqual(footerLines(), ["footer 92 92"]);

  // A phone's bar: pi's TUI renders its footer to the terminal's width, and so does the page.
  await wrapper.send({ type: "extension_footer_resize", columns: 44.7 });
  assert.deepEqual(footerLines(), ["footer 44 44"]);
  const count = footerCount();
  await wrapper.send({ type: "extension_footer_resize", columns: 44 });
  assert.equal(footerCount(), count);

  // A wide page widens it past 92; nonsense changes nothing; a tiny one is held at 20.
  await wrapper.send({ type: "extension_footer_resize", columns: 130 });
  assert.deepEqual(footerLines(), ["footer 130 130"]);
  const wide = footerCount();
  await wrapper.send({ type: "extension_footer_resize", columns: "40" });
  await wrapper.send({ type: "extension_footer_resize", columns: Number.NaN });
  assert.equal(footerCount(), wide);
  await wrapper.send({ type: "extension_footer_resize", columns: 1 });
  assert.deepEqual(footerLines(), ["footer 20 20"]);

  // The header is not the footer: it stays at 92.
  assert.deepEqual(frameEvents(events, "extension_header").map((event) => event.lines), [["header 92"]]);

  // The width is the page's: a footer set again renders to it at once.
  context.setFooter(() => ({ render: (width) => [`next ${width}`] }));
  assert.deepEqual(footerLines(), ["next 20"]);
  assert.deepEqual((await state(wrapper)).extensionFooter, ["next 20"]);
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

test("a footer nobody watches is drawn only when a page reads it, however long the run", async () => {
  let listener;
  const wrapper = new AgentSessionWrapper(makeInner({
    subscribe: (handler) => {
      listener = handler;
      return () => {};
    },
  }));
  wrapper.start();
  const context = wrapper.ui.createExtensionUiContext();
  let renders = 0;
  let text = "start";
  context.setFooter(() => ({ render: () => { renders += 1; return [text]; } }));
  assert.equal(renders, 1);

  // A background run: a thousand events and no stream.
  for (let index = 0; index < 1000; index += 1) {
    text = `step ${index}`;
    listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "x" } });
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(renders, 1);

  // A page reads the state, or opens its stream: the footer is what it is now, drawn once.
  assert.deepEqual((await state(wrapper)).extensionFooter, ["step 999"]);
  assert.equal(renders, 2);
  text = "later";
  listener({ type: "turn_end" });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const events = [];
  wrapper.onEvent((event) => events.push(event));
  assert.equal(renders, 3);
  assert.deepEqual(wrapper.extensionDisplayEvents()[0], { type: "extension_footer", lines: ["later"] });
  // The draw before subscribing reported its lines to no one: the stream sends them once.
  assert.equal(frameEvents(events, "extension_footer").length, 0);

  // Watched again, it follows the session as before.
  text = "watched";
  listener({ type: "turn_end" });
  await until(() => frameEvents(events, "extension_footer").length === 1, "A watched footer was not drawn again");
  assert.deepEqual(frameEvents(events, "extension_footer")[0].lines, ["watched"]);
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
  const directory = gitDirectory("footer-branch");
  try {
    await prepareGitBranchSource();
    const source = createGitBranchSource(directory);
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

test("a footer's factory reads the branch at once, as it may cache it and only listen after", async () => {
  const directory = gitDirectory("at-once");
  const inDirectory = { sessionManager: { getCwd: () => directory, getEntries: () => [], ...entryReads } };
  const first = createContext(inDirectory);
  const second = createContext(inDirectory);
  try {
    // A wrapper made here, not by startRpcSession(), may be ahead of the SDK's class: its
    // footer hears of the branch as of a change.
    let heard = 0;
    first.context.setFooter((_tui, _theme, footerData) => {
      footerData.onBranchChange(() => heard++);
      return { render: () => [String(footerData.getGitBranch())] };
    });
    await until(
      () => frameEvents(first.events, "extension_footer").at(-1).lines[0] === "at-once",
      "The footer never showed the branch",
    );
    assert.ok(heard <= 1);

    // With the class read, as it is before any served session's wrapper exists.
    let branch;
    second.context.setFooter((_tui, _theme, footerData) => {
      branch = footerData.getGitBranch();
      return { render: () => [String(branch)] };
    });
    assert.equal(branch, "at-once");
  } finally {
    first.wrapper.destroy();
    second.wrapper.destroy();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** The events a page gets as it opens the session's stream, up to the first one of `count`. */
async function openStream(wrapper, count) {
  const abort = new AbortController();
  const stream = createAgentEventStream(
    new Request("http://localhost/events", { signal: abort.signal }),
    wrapper.sessionId,
    Promise.resolve(wrapper),
  );
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let text = "";
  try {
    while (events.length < count) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
      const frames = text.split("\n\n");
      text = frames.pop();
      for (const frame of frames) {
        if (frame.startsWith("data: ")) events.push(JSON.parse(frame.slice(6)));
      }
    }
  } finally {
    abort.abort();
  }
  return events;
}

test("a stream opened again is told the footer, header, statuses and widgets there are now", async () => {
  const { context, wrapper } = createContext();
  context.setFooter(() => ({ render: () => ["footer"] }));
  context.setHeader(() => ({ render: () => ["header"] }));
  context.setStatus("quota", "80% left");
  context.setWidget("tasks", ["1 open"]);

  const opened = await openStream(wrapper, 4);
  assert.equal(opened[0].type, "connected");
  assert.deepEqual(opened.slice(1), [
    { type: "extension_footer", lines: ["footer"] },
    { type: "extension_header", lines: ["header"] },
    {
      type: "extension_displays",
      extensionStatuses: [{ key: "quota", text: "80% left" }],
      extensionWidgets: [{ key: "tasks", lines: ["1 open"], placement: "aboveEditor" }],
      editorSuggestion: null,
    },
  ]);

  // One removed while the page was away is removed for it too.
  context.setHeader(undefined);
  context.setStatus("quota", undefined);
  context.setWidget("tasks", undefined);
  assert.deepEqual((await openStream(wrapper, 4)).slice(1), [
    { type: "extension_footer", lines: ["footer"] },
    { type: "extension_header", lines: null },
    { type: "extension_displays", extensionStatuses: [], extensionWidgets: [], editorSuggestion: null },
  ]);
  wrapper.destroy();
});

test("a stream that reconnects to the session's new wrapper drops what the old one showed", async () => {
  // Another page switched the session to Chat only: a new wrapper, whose extensions set nothing.
  const old = createContext();
  old.context.setFooter(() => ({ render: () => ["old model"] }));
  old.context.setHeader(() => ({ render: () => ["old header"] }));
  assert.deepEqual((await openStream(old.wrapper, 3)).slice(1).map((event) => event.lines), [["old model"], ["old header"]]);
  old.wrapper.destroy();

  const replacement = createContext();
  assert.deepEqual((await openStream(replacement.wrapper, 4)).slice(1), [
    { type: "extension_footer", lines: null },
    { type: "extension_header", lines: null },
    { type: "extension_displays", extensionStatuses: [], extensionWidgets: [], editorSuggestion: null },
  ]);
  replacement.wrapper.destroy();
});

test("a footer is drawn again after a command, which may change the session with no event", async () => {
  let autoRetry = true;
  const { context, events, wrapper } = createContext({
    setAutoRetryEnabled: (enabled) => {
      autoRetry = enabled;
    },
  });
  context.setFooter(() => ({ render: () => [`retry ${autoRetry}`] }));

  await wrapper.send({ type: "set_auto_retry", enabled: false });
  await until(
    () => frameEvents(events, "extension_footer").at(-1).lines[0] === "retry false",
    "The footer was not drawn again after a command",
  );

  // A state read changes nothing and draws nothing.
  const count = frameEvents(events, "extension_footer").length;
  let renders = 0;
  context.setFooter(() => ({ render: () => [`renders ${++renders}`] }));
  await state(wrapper);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(renders, 1);
  assert.equal(frameEvents(events, "extension_footer").length, count + 1);
  wrapper.destroy();
});

test("a component that sets the frame again as a reload disposes it leaves nothing behind", async () => {
  let listener;
  const { context, events, wrapper } = createContext({
    subscribe: (handler) => {
      listener = handler;
      return () => {};
    },
  });
  wrapper.start();
  context.setHeader(() => ({
    render: () => ["old"],
    dispose: () => context.setHeader(() => ({ render: () => ["old again"] })),
  }));

  await wrapper.send({ type: "reload" });
  assert.equal((await state(wrapper)).extensionHeader, null);
  listener({ type: "turn_end" });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual(frameEvents(events, "extension_header").at(-1), { type: "extension_header", lines: null });
  assert.equal((await state(wrapper)).extensionHeader, null);
  wrapper.destroy();
});

test("a dispose() that sets the slot again keeps the component it set", () => {
  const lines = [];
  const slot = new ExtensionFrameSlot({
    onLines: (value) => lines.push(value),
    onError: (error) => assert.fail(error),
    requestRender: () => {},
  });
  slot.set(() => ({
    render: () => ["first"],
    dispose: () => slot.set(() => ({ render: () => ["second"] })),
  }));

  slot.set(undefined);
  assert.equal(slot.active, true);
  assert.deepEqual(slot.getLines(), ["second"]);
  assert.deepEqual(lines, [["first"], ["second"]]);
});

test("a line of spaces on a background colour is not blank", () => {
  assert.equal(isBlankAnsiLine(""), true);
  assert.equal(isBlankAnsiLine("   "), true);
  assert.equal(isBlankAnsiLine("\x1B[2m   \x1B[0m"), true);
  assert.equal(isBlankAnsiLine("\x1B[42m\x1B[0m"), true);
  assert.equal(isBlankAnsiLine("\x1B[42m   \x1B[0m"), false);
  assert.equal(isBlankAnsiLine("\x1B[48;5;240m  \x1B[49m"), false);
  assert.equal(isBlankAnsiLine("\x1B[48;2;10;20;30m \x1B[0m"), false);
  assert.equal(isBlankAnsiLine("\x1B[1;103m \x1B[0m"), false);
  // A foreground colour's arguments are not background codes, and an ended background draws nothing.
  assert.equal(isBlankAnsiLine("\x1B[38;5;42m   \x1B[0m"), true);
  assert.equal(isBlankAnsiLine("\x1B[38;2;41;42;43m   \x1B[0m"), true);
  assert.equal(isBlankAnsiLine("\x1B[41m\x1B[49m   "), true);
  assert.equal(isBlankAnsiLine("\x1B[2mtext\x1B[0m"), false);
  // A reversed space is drawn (an input's cursor); one after the reverse ended is not.
  assert.equal(isBlankAnsiLine("\x1B[7m \x1B[27m"), false);
  assert.equal(isBlankAnsiLine("\x1B_pi:fc\x07 \x1B_pi:/fc\x07"), false);
  assert.equal(isBlankAnsiLine("\x1B[7m\x1B[27m  "), true);
  assert.equal(isBlankAnsiLine("\x1B[7m\x1B[4:0m \x1B[27m"), false);
});
