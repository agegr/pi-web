import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { ChatInput, ModelErrorBanner, ModelScopeWarningBanner, RUN_END_CLICK_GUARD_MS, filterModelOptions, isRunEndStrayClick, modelSupportsImageInput, stacksComposerLayout } = await jiti.import("./ChatInput.tsx");
const { autoGrowTextarea, scrollTextareaCaretIntoView, replaceLinksWithMarkdown, replaceTextareaRange } = await jiti.import("../lib/composer-textarea.ts");
const { attachPickedFiles, canRestoreUserMessage, getUserMessageText, getUserMessageDraftImages, readImageFile, readImageFiles } = await jiti.import("../lib/composer-images.ts");
const { BUILTIN_SLASH_COMMANDS, canRunBuiltinSlashCommandWhileStreaming, isExactSlashCommand, offersBuiltinSlashCommandWhileStreaming, submitsSlashCommandOnEnter } = await jiti.import("../lib/composer-slash-commands.ts");
const { cycleListIndex, getUpwardMenuMaxHeight, showCompletionMenu } = await jiti.import("../lib/composer-menus.ts");
const { composerKeyAction } = await jiti.import("../lib/composer-keys.ts");
const { effectiveEnterSendMode } = await jiti.import("../hooks/useEnterSendMode.ts");
const { pasteIntoComposer } = await jiti.import("../lib/composer-paste.ts");
const { canClearBuiltinCommandInput, queueDraft, runLockedBuiltinCommand, sendDraft } = await jiti.import("../lib/composer-send.ts");
const { ModelSelector, chooseModelOption } = await jiti.import("./ModelSelector.tsx");
// As ChatInput.tsx imports it: on Windows jiti loads "@/lib/draft-store.ts"
// as a second copy, and ChatInput would never see the drafts set here (#1211).
const { clearDraft, getDraft, mergeRestoredSubmissionDraft, mergeRestoredSubmissionText, rekeyDraft, setDraft } = await jiti.import("@/lib/draft-store");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

/** Sets globals for one test; the returned function puts back what was there, or removes them. */
function replaceGlobals(values) {
  const saved = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  Object.assign(globalThis, values);
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  };
}

test("preserves pasted HTML links as Markdown without changing plain text layout", () => {
  const link = (label, href, occurrence = 0) => ({ label, href, occurrence });

  assert.equal(
    replaceLinksWithMarkdown(
      "Jobs:\nEngineer\nEngineer\nDone",
      [link("Engineer", "https://example.com/1"), link("Engineer", "https://example.com/2", 1)],
    ),
    "Jobs:\n[Engineer](https://example.com/1)\n[Engineer](https://example.com/2)\nDone",
  );
  assert.equal(
    replaceLinksWithMarkdown("Read [this]", [link("[this]", "https://example.com/a_(b)")]),
    "Read [\\[this\\]](https://example.com/a_\\(b\\))",
  );
  assert.equal(
    replaceLinksWithMarkdown("Engineer and Engineer", [link("Engineer", "https://example.com/job", 1)]),
    "Engineer and [Engineer](https://example.com/job)",
  );
  assert.equal(replaceLinksWithMarkdown("plain text", [link("missing", "https://example.com")]), null);
});

test("a pasted link whose text is its address stays as it is", () => {
  const link = (label, href, occurrence = 0) => ({ label, href, occurrence });
  // null leaves the paste to the browser.
  assert.equal(replaceLinksWithMarkdown("See https://example.com", [link("https://example.com", "https://example.com/")]), null);
  assert.equal(replaceLinksWithMarkdown("me@example.com", [link("me@example.com", "mailto:me@example.com")]), null);
  assert.equal(
    replaceLinksWithMarkdown("https://example.com/a and the docs", [link("https://example.com/a", "https://example.com/a"), link("docs", "https://example.com/docs")]),
    "https://example.com/a and the [docs](https://example.com/docs)",
  );
  // Text that names another address than the link's keeps both.
  assert.equal(
    replaceLinksWithMarkdown("https://example.com/a", [link("https://example.com/a", "https://example.com/b")]),
    "[https://example.com/a](https://example.com/b)",
  );
});

test("pasted non-image files take the chat attach path, images stay prompt images", () => {
  const img = { name: "shot.png", type: "image/png" };
  const pdf = { name: "doc.pdf", type: "application/pdf" };
  const txt = { name: "notes.txt", type: "text/plain" };
  const item = (file) => (typeof file.getAsFile === "function" ? file : { kind: "file", type: file.type, getAsFile: () => file });

  function paste(files, { compact = false, withAttach = true } = {}) {
    const images = [];
    const attached = [];
    const nativeEvent = { defaultPrevented: false };
    pasteIntoComposer({
      clipboardData: { items: files.map((file) => item(file)), getData: () => "" },
      currentTarget: { selectionStart: 0, selectionEnd: 0, isConnected: true },
      nativeEvent,
      preventDefault() { nativeEvent.defaultPrevented = true; },
    }, {
      compact,
      processImageFiles: (list) => images.push(...list),
      ...(withAttach ? { onAttachFiles: (list) => attached.push(...list) } : {}),
      pendingPasteRef: { current: null },
      valueRef: { current: "" }, setValue() {}, setHistoryMenuOpen() {}, updateAtQuery() {}, updateHashQuery() {},
    });
    return { images, attached, prevented: nativeEvent.defaultPrevented };
  }

  // One upload path for paste, attach button and chat drop; the clipboard's empty text is not pasted.
  assert.deepEqual(paste([pdf]), { images: [], attached: [pdf], prevented: true });
  // Images keep going straight to prompt attachments, even when a chat attach handler exists.
  assert.deepEqual(paste([img]), { images: [img], attached: [], prevented: true });
  assert.deepEqual(paste([img, pdf, txt]), { images: [img], attached: [pdf, txt], prevented: true });
  // Without an attach handler (quote composer or a bare ChatInput) non-image files stay ignored.
  assert.deepEqual(paste([pdf], { withAttach: false }), { images: [], attached: [], prevented: false });
  assert.deepEqual(paste([img, pdf], { compact: true }), { images: [], attached: [], prevented: false });
  // A file item the browser refuses to expose has no effect.
  const nullFile = { kind: "file", type: "application/pdf", getAsFile: () => null };
  assert.deepEqual(paste([nullFile]), { images: [], attached: [], prevented: false });
});

test("an image that cannot be read is named, and the others keep their order", async (t) => {
  const readers = [];
  t.after(replaceGlobals({ FileReader: class {
    readAsDataURL() { readers.push(this); }
  } }));
  const files = ["a.png", "b.png", "c.png"].map((name) => ({ name, type: "image/png" }));
  const batch = readImageFiles(files);
  readers[2].result = "data:image/png;base64,Yw==";
  readers[2].onload();
  readers[1].onerror(new Error("gone"));
  readers[0].result = "data:image/png;base64,YQ==";
  readers[0].onload();
  assert.deepEqual(await batch, {
    images: [{ file: files[0], data: "YQ==", mimeType: "image/png" }, { file: files[2], data: "Yw==", mimeType: "image/png" }],
    failed: ["b.png"],
  });
});

test("a phone stacks the streaming buttons under the draft instead of beside it", () => {
  // Two buttons in the draft's row leave the placeholder about 150px on a 360px
  // phone. Only a streaming run has those buttons; idle keeps the icon-only send
  // button in the row, and a desktop has width for the row either way.
  assert.equal(stacksComposerLayout(false, false, false), false);
  assert.equal(stacksComposerLayout(false, false, true), false);
  assert.equal(stacksComposerLayout(false, true, false), false);
  assert.equal(stacksComposerLayout(false, true, true), true);
  // Quote mode always stacks: it is a short excerpt, whichever platform shows it.
  assert.equal(stacksComposerLayout(true, false, false), true);
  assert.equal(stacksComposerLayout(true, true, false), true);
});

test("a desktop run keeps Stop in the controls row, never beside Steer and Follow-up", () => {
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, onAbort() {}, onSteer() {}, onFollowUp() {}, isStreaming: true,
    })),
  );
  const [composerRow, controls] = html.split('class="chat-input-controls"');
  assert.doesNotMatch(composerRow, /title="Stop agent"/);
  assert.match(controls, /title="Stop agent"/);
  assert.match(composerRow, /<span class="chat-composer-run-label">Steer<\/span>/);
});

// composerKeyAction's state from the composer's own names (the cases below were written
// against them), with a streaming, idle-menu composer as the default. `enterSendMode` is
// the Send key stored on this browser ("unset": none), turned into the shortcut in effect
// as useEnterSendMode does.
function keyState(overrides) {
  const old = {
    now: 1000, lastCompositionEndAtRef: { current: 0 },
    isMobile: false, isStreaming: true, enterSendMode: "unset", extensionUiOpen: false, extensionUiWaiting: false,
    onSteer() {}, onFollowUp() {}, onAbort: undefined,
    onScrollTranscript() {}, draftScrolls: false,
    historyMenuOpen: false, inputHistory: ["previous"], historyActiveIndex: 0,
    slashMenuOpen: false, slashQuery: null, displayedSlashCommands: [{}], slashActiveIndex: 0,
    argumentCompletions: [], argumentCompletionIndex: 0,
    atMenuOpen: false, atQuery: null, atMatches: [{}], atActiveIndex: 0,
    hashMenuOpen: false, hashQuery: null, hashMatches: [], hashActiveIndex: 0,
    value: "",
    ...overrides,
  };
  return {
    now: old.now,
    lastCompositionEndAt: old.lastCompositionEndAtRef.current,
    isMobile: old.isMobile, enterSendMode: effectiveEnterSendMode(old.enterSendMode, old.isMobile), isStreaming: old.isStreaming,
    extensionUiOpen: old.extensionUiOpen, extensionUiWaiting: old.extensionUiWaiting,
    canSteer: Boolean(old.onSteer), canFollowUp: Boolean(old.onFollowUp), canAbort: Boolean(old.onAbort),
    canScrollTranscript: Boolean(old.onScrollTranscript), draftScrolls: () => old.draftScrolls,
    argumentCompletionOwnsEscape: () => false,
    argumentCompletions: { open: true, index: old.argumentCompletionIndex, items: old.argumentCompletions },
    history: { open: old.historyMenuOpen, index: old.historyActiveIndex, items: old.inputHistory },
    slash: { open: old.slashMenuOpen && old.slashQuery !== null, selected: old.displayedSlashCommands[old.slashActiveIndex] },
    at: { open: old.atMenuOpen && old.atQuery !== null, index: old.atActiveIndex, items: old.atMatches },
    hash: { open: old.hashMenuOpen && old.hashQuery !== null, index: old.hashActiveIndex, items: old.hashMatches },
    value: old.value,
  };
}

/** The name each case expects for what the key did. */
function keyActionLabel(action) {
  switch (action.type) {
    case "queue": return action.mode;
    case "send": case "sendSlash": return "send";
    case "prevent": return "prevented";
    case "applySlash": return "slash";
    case "applyAt": return "file";
    case "applyHistory": return "history";
    case "applyHash": return "hash";
    default: return action.type;
  }
}

test("follow-up shortcuts preserve newline, IME, mobile and completion behavior", () => {
  const cases = [
    ["Enter steers", {}, {}, "steer"],
    ["Alt+Enter follows up", { altKey: true }, {}, "followup"],
    ["idle Alt+Enter sends", { altKey: true }, { isStreaming: false }, "send"],
    ["Shift+Enter inserts a newline", { shiftKey: true }, {}, "native"],
    ["Alt+Shift+Enter keeps native behavior", { altKey: true, shiftKey: true }, {}, "native"],
    ["composition ref blocks sending", { altKey: true }, { isComposingRef: { current: true } }, "native"],
    ["native composition blocks sending", { altKey: true, nativeEvent: { isComposing: true } }, {}, "native"],
    ["IME keyCode blocks sending", { altKey: true, nativeEvent: { keyCode: 229 } }, {}, "native"],
    ["composition grace blocks sending", { altKey: true }, { lastCompositionEndAtRef: { current: 950 } }, "prevented"],
    ["mobile Alt+Enter keeps native behavior", { altKey: true }, { isMobile: true }, "native"],
    ["mobile composition grace cannot send", { altKey: true }, { isMobile: true, lastCompositionEndAtRef: { current: 950 } }, "native"],
    ["mobile Ctrl+Alt+Enter follows up", { altKey: true, ctrlKey: true }, { isMobile: true }, "followup"],
    ["mobile Cmd+Alt+Enter follows up", { altKey: true, metaKey: true }, { isMobile: true }, "followup"],
    ["mobile modified Enter respects composition grace", { altKey: true, ctrlKey: true }, { isMobile: true, lastCompositionEndAtRef: { current: 950 } }, "prevented"],
    ["Enter falls back to follow-up", {}, { onSteer: undefined }, "followup"],
    ["Alt+Enter falls back to steer", { altKey: true }, { onFollowUp: undefined }, "steer"],
    ["slash completion takes priority", { altKey: true }, { slashMenuOpen: true, slashQuery: "help" }, "slash"],
    ["available built-in commands take priority", { altKey: true }, { slashMenuOpen: true, slashQuery: "copy", value: "/copy", displayedSlashCommands: [{ name: "copy", source: "builtin", availableWhileStreaming: true }] }, "send"],
    ["pi's built-in /mcp submits at once, also while streaming", {}, { slashMenuOpen: true, slashQuery: "mcp", value: "/mcp", displayedSlashCommands: [{ name: "mcp", source: "extension", sourceInfo: { path: "builtin:mcp" } }] }, "send"],
    ["another extension's /mcp completes first", {}, { slashMenuOpen: true, slashQuery: "mcp", value: "/mcp", displayedSlashCommands: [{ name: "mcp", source: "extension", sourceInfo: { path: "/ext/mcp.ts" } }] }, "slash"],
    ["file completion takes priority", { altKey: true }, { atMenuOpen: true, atQuery: {} }, "file"],
    ["history selection takes priority", { altKey: true }, { historyMenuOpen: true }, "history"],
    ["Ctrl+Enter mode: Enter inserts a newline", {}, { enterSendMode: "ctrlEnter", isStreaming: false }, "native"],
    ["Ctrl+Enter mode: Ctrl+Enter sends", { ctrlKey: true }, { enterSendMode: "ctrlEnter", isStreaming: false }, "send"],
    ["Ctrl+Enter mode: Cmd+Enter steers", { metaKey: true }, { enterSendMode: "ctrlEnter" }, "steer"],
    ["Ctrl+Enter mode: composition grace blocks the newline", {}, { enterSendMode: "ctrlEnter", lastCompositionEndAtRef: { current: 950 } }, "prevented"],
    ["Ctrl+Enter mode: Enter picks a file", {}, { enterSendMode: "ctrlEnter", atMenuOpen: true, atQuery: {} }, "file"],
    ["Ctrl+Enter mode: Enter picks from history", {}, { enterSendMode: "ctrlEnter", historyMenuOpen: true }, "history"],
    ["Ctrl+Enter mode: Enter completes an exact slash command instead of sending it", {}, { enterSendMode: "ctrlEnter", isStreaming: false, slashMenuOpen: true, slashQuery: "copy", value: "/copy", displayedSlashCommands: [{ name: "copy", source: "builtin" }] }, "slash"],
    ["Ctrl+Enter mode: Ctrl+Enter sends an exact slash command", { ctrlKey: true }, { enterSendMode: "ctrlEnter", isStreaming: false, slashMenuOpen: true, slashQuery: "copy", value: "/copy", displayedSlashCommands: [{ name: "copy", source: "builtin" }] }, "send"],
    ["mobile without a choice: Enter inserts a newline", {}, { isMobile: true }, "native"],
    ["mobile without a choice: Enter leaves the file menu to the newline", {}, { isMobile: true, atMenuOpen: true, atQuery: {} }, "native"],
    ["mobile without a choice: Ctrl+Enter picks a file", { ctrlKey: true }, { isMobile: true, atMenuOpen: true, atQuery: {} }, "file"],
    ["mobile Ctrl+Enter mode: Enter inserts a newline", {}, { enterSendMode: "ctrlEnter", isMobile: true }, "native"],
    // Enter sends on a phone once Send key is set to Enter there (#1993).
    ["mobile Enter mode: Enter sends", {}, { enterSendMode: "enter", isMobile: true, isStreaming: false }, "send"],
    ["mobile Enter mode: Enter steers", {}, { enterSendMode: "enter", isMobile: true }, "steer"],
    ["mobile Enter mode: Alt+Enter follows up", { altKey: true }, { enterSendMode: "enter", isMobile: true }, "followup"],
    ["mobile Enter mode: Shift+Enter inserts a newline", { shiftKey: true }, { enterSendMode: "enter", isMobile: true }, "native"],
    ["mobile Enter mode: composition keeps its Enter", {}, { enterSendMode: "enter", isMobile: true, isComposingRef: { current: true } }, "native"],
    ["mobile Enter mode: composition grace blocks sending", {}, { enterSendMode: "enter", isMobile: true, lastCompositionEndAtRef: { current: 950 } }, "prevented"],
    ["mobile Enter mode: Enter picks a file", {}, { enterSendMode: "enter", isMobile: true, atMenuOpen: true, atQuery: {} }, "file"],
    ["mobile Enter mode: Enter picks from history", {}, { enterSendMode: "enter", isMobile: true, historyMenuOpen: true }, "history"],
    ["mobile Enter mode: Enter sends an exact slash command", {}, { enterSendMode: "enter", isMobile: true, isStreaming: false, slashMenuOpen: true, slashQuery: "copy", value: "/copy", displayedSlashCommands: [{ name: "copy", source: "builtin" }] }, "send"],
    // An extension's dialog hides the menus (#1678): Enter must not pick from one the user cannot see.
    ["an open extension dialog hides slash completion", {}, { isStreaming: false, extensionUiOpen: true, slashMenuOpen: true, slashQuery: "help" }, "send"],
    ["an open extension dialog hides file completion", {}, { isStreaming: false, extensionUiOpen: true, atMenuOpen: true, atQuery: {} }, "send"],
    ["an open extension dialog hides history selection", {}, { isStreaming: false, extensionUiOpen: true, historyMenuOpen: true }, "send"],
    ["session completion takes priority", { key: "Tab" }, { hashMenuOpen: true, hashQuery: {}, hashMatches: [{}] }, "hash"],
    ["an open extension dialog hides session completion", { key: "Tab" }, { extensionUiOpen: true, hashMenuOpen: true, hashQuery: {}, hashMatches: [{}] }, "native"],
  ];
  for (const [name, keys, state, expected] of cases) {
    const { key = "Enter", nativeEvent, ...modifiers } = keys;
    const action = composerKeyAction({
      key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...modifiers,
      isComposing: Boolean(state.isComposingRef?.current || nativeEvent?.isComposing || nativeEvent?.keyCode === 229),
    }, keyState(state));
    assert.equal(keyActionLabel(action), expected, name);
  }
});

test("Tab or the right arrow takes a suggested message and Esc dismisses it, after the menus", () => {
  const base = { isStreaming: false, value: "" };
  const cases = [
    ["Tab", {}, {}, "acceptSuggestion"],
    ["ArrowRight", {}, {}, "acceptSuggestion"],
    ["Escape", {}, {}, "dismissSuggestion"],
    ["Tab", { shiftKey: true }, {}, "native"],
    ["Tab", { isComposing: true }, {}, "native"],
    ["ArrowUp", {}, { inputHistory: ["earlier"] }, "openHistory"],
    ["Escape", {}, { historyMenuOpen: true }, "closeHistory"],
    ["a", {}, {}, "native"],
  ];
  for (const [key, keys, state, expected] of cases) {
    const event = { key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isInterrupt: key === "Escape", isComposing: false, ...keys };
    assert.equal(composerKeyAction(event, { ...keyState({ ...base, ...state }), suggestionShown: true }).type, expected, `${key} ${JSON.stringify(keys)}`);
  }
  const tab = { key: "Tab", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isInterrupt: false, isComposing: false };
  assert.equal(composerKeyAction(tab, keyState(base)).type, "native", "without a suggestion Tab moves the focus");
});

test("PageUp and PageDown scroll the transcript from the composer, as pi's fullscreen TUI does (#2351)", () => {
  const cases = [
    ["while a reply streams", {}, {}, "scrollTranscript"],
    ["with a draft", {}, { isStreaming: false, value: "draft" }, "scrollTranscript"],
    ["on a phone's hardware keyboard", {}, { isMobile: true }, "scrollTranscript"],
    ["beside an extension's dialog, which hides the menus", {}, { extensionUiOpen: true, atMenuOpen: true, atQuery: {} }, "scrollTranscript"],
    ["no transcript yet", {}, { onScrollTranscript: undefined }, "native"],
    ["a draft that scrolls itself", {}, { draftScrolls: true, value: "long" }, "native"],
    ["Shift selects by page", { shiftKey: true }, {}, "native"],
    ["Ctrl switches browser tabs", { ctrlKey: true }, {}, "native"],
    ["an IME composition keeps its candidate pages", { isComposing: true }, {}, "native"],
    ["the slash menu", {}, { slashMenuOpen: true, slashQuery: "c" }, "native"],
    ["the file menu", {}, { atMenuOpen: true, atQuery: {} }, "native"],
    ["the session menu", {}, { hashMenuOpen: true, hashQuery: {} }, "native"],
    ["the history menu", {}, { historyMenuOpen: true }, "native"],
    ["argument completions", {}, { argumentCompletions: [{}] }, "native"],
  ];
  for (const [name, keys, state, expected] of cases) {
    for (const [key, direction] of [["PageUp", "up"], ["PageDown", "down"]]) {
      const action = composerKeyAction({
        key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isInterrupt: false, isComposing: false, ...keys,
      }, keyState(state));
      assert.deepEqual(action, expected === "native" ? { type: "native" } : { type: "scrollTranscript", direction }, `${key}: ${name}`);
    }
  }
});

test("file mention insertion uses one native undoable edit", () => {
  const originalDocument = globalThis.document;
  const calls = [];
  const textarea = {
    value: '@"my/"',
    selectionStart: 5,
    selectionEnd: 5,
    focus() { calls.push(["focus"]); },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
      calls.push(["selection", start, end]);
    },
  };
  globalThis.document = {
    execCommand(command, _showUi, text = "") {
      calls.push(["command", command, text]);
      if (command === "delete") {
        textarea.value = textarea.value.slice(0, --textarea.selectionStart) + textarea.value.slice(textarea.selectionEnd);
        textarea.selectionEnd = textarea.selectionStart;
      } else if (command === "insertText") {
        textarea.value = textarea.value.slice(0, textarea.selectionStart) + text + textarea.value.slice(textarea.selectionEnd);
        textarea.selectionStart += text.length;
        textarea.selectionEnd = textarea.selectionStart;
      } else if (command === "forwardDelete") {
        textarea.value = textarea.value.slice(0, textarea.selectionStart) + textarea.value.slice(textarea.selectionStart + 1);
      }
      return true;
    },
  };

  try {
    replaceTextareaRange(textarea, 0, 6, '@"my dir/"', 9);
    assert.equal(textarea.value, '@"my dir/"');
    assert.deepEqual(calls, [
      ["focus"],
      ...Array.from({ length: 5 }, () => ["command", "delete", ""]),
      ["command", "insertText", '@"my dir/"'],
      ["command", "forwardDelete", ""],
      ["selection", 9, 9],
    ]);

    calls.length = 0;
    Object.assign(textarea, { value: "hello selected", selectionStart: 6, selectionEnd: 14 });
    replaceTextareaRange(textarea, 6, 14, "@file ");
    assert.equal(textarea.value, "hello @file ");
    assert.deepEqual(calls, [
      ["focus"],
      ["selection", 6, 14],
      ["command", "insertText", "@file "],
    ]);
  } finally {
    globalThis.document = originalDocument;
  }
});

test("file mention insertion falls back to a plain edit when execCommand refuses", () => {
  const originalDocument = globalThis.document;
  const events = [];
  const textarea = {
    value: "AAA @re BBB",
    selectionStart: 7,
    selectionEnd: 7,
    focus() {},
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
    setRangeText(text, start, end, mode) {
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
      if (mode === "end") this.selectionStart = this.selectionEnd = start + text.length;
    },
    dispatchEvent(event) { events.push([event.type, event.bubbles]); return true; },
  };
  globalThis.document = { execCommand: () => false };

  try {
    replaceTextareaRange(textarea, 4, 7, "@readme.md ");
    assert.equal(textarea.value, "AAA @readme.md  BBB");
    assert.equal(textarea.selectionStart, 15);
    assert.deepEqual(events, [["input", true]]);

    events.length = 0;
    Object.assign(textarea, { value: "hello selected", selectionStart: 6, selectionEnd: 14 });
    replaceTextareaRange(textarea, 6, 14, "@file ");
    assert.equal(textarea.value, "hello @file ");
    assert.deepEqual(events, [["input", true]]);
  } finally {
    globalThis.document = originalDocument;
  }
});

test("a plain-text paste the browser dropped is inserted from the event's own text (#1513)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(replaceGlobals({ document: undefined, DOMParser: undefined, requestAnimationFrame: undefined }));

  // inputFollows: the browser's own insertion fired input (handleInput clears the ref).
  function paste({ text, html = "", links = [], inputFollows = false, connected = true }) {
    const inserted = [];
    const pendingPasteRef = { current: null };
    // execCommand refuses, so replaceTextareaRange edits through setRangeText: one call per insertion.
    globalThis.document = { execCommand: () => false };
    globalThis.DOMParser = class {
      parseFromString() {
        return {
          body: {},
          querySelectorAll: () => links.map(([label, href]) => ({ textContent: label, getAttribute: () => href })),
          createRange: () => ({ setStart() {}, setEndBefore() {}, toString: () => "" }),
        };
      }
    };
    globalThis.requestAnimationFrame = () => {};
    const nativeEvent = { defaultPrevented: false };
    pasteIntoComposer({
      clipboardData: { items: [], getData: (type) => (type === "text/plain" ? text : type === "text/html" ? html : "") },
      currentTarget: {
        value: "a draft", selectionStart: 2, selectionEnd: 5, isConnected: connected,
        focus() {}, setSelectionRange() {}, dispatchEvent: () => true,
        setRangeText(value, start, end) { inserted.push([start, end, value]); },
      },
      nativeEvent,
      preventDefault() { nativeEvent.defaultPrevented = true; },
    }, {
      compact: false, processImageFiles() {}, pendingPasteRef,
      valueRef: { current: "" }, setValue() {}, setHistoryMenuOpen() {}, updateAtQuery() {}, updateHashQuery() {},
    });
    if (inputFollows) pendingPasteRef.current = null;
    // Runs only timers of 0 ms.
    t.mock.timers.tick(0);
    return { inserted, prevented: nativeEvent.defaultPrevented, pending: pendingPasteRef.current };
  }

  // The native paste stays in charge: never prevented, nothing inserted twice.
  assert.deepEqual(paste({ text: "dictated", inputFollows: true }), { inserted: [], prevented: false, pending: null });
  // Dropped by the browser: the delivered text replaces the selection at paste time.
  assert.deepEqual(paste({ text: "dictated" }), { inserted: [[2, 5, "dictated"]], prevented: false, pending: null });
  // Rich text without links pastes natively too, and is recovered the same way.
  assert.deepEqual(paste({ text: "rich", html: "<b>rich</b>" }).inserted, [[2, 5, "rich"]]);
  // The link path takes the paste over itself: nothing to recover.
  assert.deepEqual(paste({ text: "rich", html: "<a>rich</a>", links: [["rich", "https://example.com"]] }), { inserted: [], prevented: true, pending: null });
  assert.deepEqual(paste({ text: "", html: "" }).inserted, []);
  assert.deepEqual(paste({ text: "gone", connected: false }).inserted, []);
});

test("slash and session menus hide a miss without waiting for whitespace", () => {
  assert.equal(showCompletionMenu("usr/local/bin", 0), false);
  assert.equal(showCompletionMenu("2090", 0), false);
  assert.equal(showCompletionMenu("agent harness", 0, true), true);
  assert.equal(showCompletionMenu("agent harness", 0), false);
  assert.equal(showCompletionMenu("agent", 1), true);
  assert.equal(showCompletionMenu("", 0), true);
});

test("an empty menu can be dismissed but leaves the caret keys alone; IME owns its arrows", () => {
  const slash = keyState({ value: "/usr/bin", slashMenuOpen: true, slashQuery: "usr/bin", displayedSlashCommands: [] });
  const hash = keyState({ value: "see #2090", hashMenuOpen: true, hashQuery: { start: 4, query: "2090" } });
  const commands = keyState({ value: "/", slashMenuOpen: true, slashQuery: "", displayedSlashCommands: BUILTIN_SLASH_COMMANDS });
  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
    assert.equal(composerKeyAction({ key }, slash).type, "native");
    assert.equal(composerKeyAction({ key }, hash).type, "native");
    assert.equal(composerKeyAction({ key }, commands).type, "moveSlash");
    assert.equal(composerKeyAction({ key, isComposing: true }, commands).type, "native");
  }
  assert.equal(composerKeyAction({ key: "Escape" }, slash).type, "closeSlash");
  assert.equal(composerKeyAction({ key: "Escape" }, hash).type, "closeHash");
  assert.equal(composerKeyAction({ key: "Escape", isInterrupt: true }, { ...hash, isStreaming: true, canAbort: true }).type, "closeHash");
});

test("file mention arrows wrap around the match list", () => {
  const move = (key, atActiveIndex, length) => {
    const action = composerKeyAction(
      { key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false },
      keyState({ isStreaming: false, inputHistory: [], value: "@file", atMenuOpen: true, atQuery: {}, atMatches: Array.from({ length }, () => ({})), atActiveIndex }),
    );
    return action.type === "selectAt" ? action.index : null;
  };

  assert.equal(move("ArrowDown", 0, 3), 1);
  assert.equal(move("ArrowDown", 2, 3), 0);
  assert.equal(move("ArrowUp", 0, 3), 2);
  assert.equal(move("ArrowUp", 1, 3), 0);
  assert.equal(move("ArrowDown", 0, 1), 0);
  assert.equal(move("ArrowDown", 0, 0), 0);
});

test("cycleListIndex wraps in both directions", () => {
  assert.equal(cycleListIndex(0, 3, 1), 1);
  assert.equal(cycleListIndex(2, 3, 1), 0);
  assert.equal(cycleListIndex(0, 3, -1), 2);
  assert.equal(cycleListIndex(1, 3, -1), 0);
  assert.equal(cycleListIndex(0, 1, 1), 0);
  assert.equal(cycleListIndex(4, 0, 1), 0);
  assert.equal(cycleListIndex(-1, 4, 1), 0);
});

test("shows the follow-up shortcut in the button tooltip", () => {
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, onAbort() {}, onFollowUp() {}, isStreaming: true,
    })),
  );

  assert.match(html, /title="Queue this message after the agent finishes \(Alt\/Option\+Enter\)"/);
  assert.match(html, /aria-keyshortcuts="Alt\+Enter"/);
});

test("while an extension's question waits beside a run, the composer says so and its queue buttons wait", (t) => {
  // A draft typed before the question came: the buttons would otherwise take it.
  const draftKey = "waiting-extension-draft";
  setDraft(draftKey, { value: "my answer", images: [] });
  t.after(() => clearDraft(draftKey));
  const render = (awaitsAnswer) => renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, onAbort() {}, onSteer() {}, onFollowUp() {}, isStreaming: true, extensionUiWaiting: true, awaitsAnswer, draftKey,
    })),
  );
  const queueButtons = (html) => [...html.matchAll(/<button [^>]*aria-label="(?:Steer|Follow-up)"[^>]*>/g)].map((match) => match[0]);

  const waiting = render(true);
  assert.match(waiting, />my answer<\/textarea>/);
  assert.match(waiting, /placeholder="Waiting for your answer above…"/);
  assert.equal(queueButtons(waiting).length, 2);
  for (const button of queueButtons(waiting)) {
    assert.match(button, /\bdisabled=""/);
    assert.match(button, /title="Waiting for your answer above…"/);
  }

  // A panel a command opened is there too, but asks nothing.
  const running = render(false);
  assert.match(running, /placeholder="Steer now \/ queue follow-up\.\.\."/);
  assert.equal(queueButtons(running).length, 2);
  for (const button of queueButtons(running)) assert.doesNotMatch(button, /\bdisabled=""/);
});

test("scrolls a long queue inside its own box, under the count and Recall (#1428)", () => {
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, onAbort() {}, onSteer() {}, onFollowUp() {}, onRecallQueue() {}, isStreaming: true,
      queuedMessages: { steering: Array.from({ length: 19 }, (_, i) => `steer-${i}`), followUp: ["follow-up-0"] },
    })),
  );
  const rows = html.match(/<div style="max-height:min\(180px[^"]*overflow-y:auto[^"]*">(.*)$/s);
  assert.ok(rows, "queued rows sit in a capped scroll box");
  assert.match(html.slice(0, rows.index), /Queued · 20<\/span>.*Recall to input<\/button>/s);
  assert.deepEqual([...rows[1].matchAll(/<div title="([^"]+)"/g)].map((match) => match[1]),
    [...Array.from({ length: 19 }, (_, i) => `steer-${i}`), "follow-up-0"]);
});

test("the composer stays editable while compacting and says messages queue", () => {
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, isCompacting: true,
    })),
  );

  assert.doesNotMatch(html, /<textarea[^>]*\bdisabled\b/);
  assert.match(html, /placeholder="Compacting… messages queue until it finishes"/);
});

test("the draft takes its text's direction", () => {
  // `dir="auto"`: a Persian or Arabic draft aligns and punctuates from the right,
  // an English one as before.
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, onAbort() {},
    })),
  );

  assert.match(html, /<textarea[^>]*\bdir="auto"/);
});

test("the composer textarea hides horizontal overflow so Safari does not draw a horizontal scrollbar over the placeholder", () => {
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, onAbort() {},
    })),
  );

  const textareaTag = html.match(/<textarea\b[^>]*>/)?.[0] ?? "";
  assert.match(textareaTag, /overflow-x:hidden/);
  assert.match(textareaTag, /overflow-y:hidden/);
  assert.doesNotMatch(textareaTag, /overflow:auto/);
});

test("ignores a pointer click that reaches Stop's slot just as the run ends", () => {
  assert.equal(isRunEndStrayClick(1, 0), true);
  assert.equal(isRunEndStrayClick(2, RUN_END_CLICK_GUARD_MS - 1), true);
  assert.equal(isRunEndStrayClick(1, RUN_END_CLICK_GUARD_MS), false);
  assert.equal(isRunEndStrayClick(1, Number.POSITIVE_INFINITY), false, "no run has ended yet");
  assert.equal(isRunEndStrayClick(0, 0), false, "Enter/Space on a focused button is never a stray click");
  assert.ok(RUN_END_CLICK_GUARD_MS <= 700, "a deliberate click after a run must not wait noticeably");
});

test("renders the upstream model error", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelErrorBanner, {
        error: "Invalid models.json schema:\nproviders.custom.models.0.id must not be empty",
      }),
    ),
  );

  assert.match(html, /role="alert"/);
  assert.match(html, /Model error/);
  assert.match(html, /providers\.custom\.models\.0\.id must not be empty/);
});

test("does not render an empty model error", () => {
  assert.equal(
    renderToStaticMarkup(
      React.createElement(I18nProvider, null, React.createElement(ModelErrorBanner, { error: null })),
    ),
    "",
  );
});

test("renders enabledModels scope warnings", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelScopeWarningBanner, {
        warnings: ['No models match pattern "ghost-gateway/*"'],
      }),
    ),
  );

  assert.match(html, /Model scope warning/);
  assert.match(html, /ghost-gateway/);
  assert.equal(
    renderToStaticMarkup(
      React.createElement(I18nProvider, null, React.createElement(ModelScopeWarningBanner, { warnings: [] })),
    ),
    "",
  );
});

test("keeps the model selector visible when a model error leaves no options", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        modelError: "Invalid models.json schema",
        modelList: [],
        modelNames: {},
      }),
    ),
  );

  assert.match(html, />No models</);
  assert.match(html, /title="No available models"/);
});

test("renders the read-only tool preset as the active selection", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onToolPresetChange() {},
        isStreaming: false,
        toolPreset: "read-only",
      }),
    ),
  );

  assert.match(html, /title="Change tool preset: read-only"/);
  assert.match(html, />read-only<\/span>/);
});

test("renders the empty tool preset as Chat only", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onToolPresetChange() {},
        isStreaming: false,
        toolPreset: "none",
      }),
    ),
  );

  assert.match(html, /title="Change tool preset: Chat only"/);
  assert.match(html, />Chat only<\/span>/);
});

test("renders the compact composer with the standard Send button and no session controls", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        isStreaming: false,
        compact: true,
      }),
    ),
  );

  assert.match(html, /<textarea/);
  assert.match(html, />Send<\/button>/);
  assert.equal((html.match(/<button\b/g) ?? []).length, 1);
  assert.doesNotMatch(html, /type="file"|Attach files|Change tool preset/);
});

test("the attach button takes any file when the chat handles them, and images only otherwise (#1101)", () => {
  const render = (props) => renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, onAbort() {}, isStreaming: false, ...props,
    })),
  );
  const fileInput = (html) => html.match(/<input[^>]*type="file"[^>]*>/)?.[0] ?? "";

  const html = render({ onAttachFiles() {} });
  assert.match(html, /title="Attach files"/);
  assert.match(fileInput(html), /multiple=""/);
  // No accept list and no capture: phones offer files, the photo library and the camera.
  assert.doesNotMatch(fileInput(html), /accept=|capture=/);

  assert.match(fileInput(render({})), /accept="image\/\*"/);
});

test("picked files go to the chat's attach handler, or attach as images without one (#1101)", () => {
  const photo = new File(["x"], "photo.png", { type: "image/png" });
  const report = new File(["x"], "report.pdf", { type: "application/pdf" });
  const pick = (context) => {
    const calls = { attached: [], images: [] };
    const target = { files: [photo, report], value: "C:\\fakepath\\photo.png" };
    const { onAttachFiles } = context(calls);
    attachPickedFiles(target, onAttachFiles, (files) => calls.images.push([...files]));
    return { ...calls, value: target.value };
  };

  assert.deepEqual(
    pick((calls) => ({ onAttachFiles: (files) => calls.attached.push([...files]) })),
    { attached: [[photo, report]], images: [], value: "" },
  );
  assert.deepEqual(pick(() => ({ onAttachFiles: undefined })), { attached: [], images: [[photo, report]], value: "" });
});

test("shows and locks the optimistic model while a switch is pending", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        model: { provider: "deepseek", modelId: "deepseek-v4-flash" },
        modelList: [{ provider: "deepseek", id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
        modelSwitching: true,
      }),
    ),
  );

  assert.match(html, /title="Switching model"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /disabled=""/);
  assert.match(html, />DeepSeek V4 Flash</);
  assert.match(html, /class="animate-spin motion-reduce:animate-none"/);
});

test("the live model selector can reapply its current model without changing draft-field selection behavior", () => {
  const option = { provider: "fixture", modelId: "same-id", name: "Fixture" };
  for (const [active, automatic, live, expected] of [
    [true, false, true, "reselect"],
    [true, false, false, null],
    [true, true, true, "change"],
    [false, false, true, "change"],
  ]) {
    const calls = [];
    chooseModelOption(option, {
      value: active ? option : null, isAutoSelection: automatic,
      setOpen: (value) => calls.push(["open", value]),
      setFilter: (value) => calls.push(["filter", value]),
      onChange: (provider, id) => calls.push(["change", provider, id]),
      onReselect: live ? (provider, id) => calls.push(["reselect", provider, id]) : undefined,
    });
    assert.deepEqual(calls, [["open", false], ["filter", ""], ...(expected ? [[expected, option.provider, option.modelId]] : [])]);
  }
  assert.match(readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"), /onReselect=\{onModelChange\}/);
});

test("filters model options by name, id, provider and provider/id", () => {
  const options = [
    { provider: "ollama", modelId: "qwen3:latest", name: "Qwen 3" },
    { provider: "anthropic", modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    { provider: "openai", modelId: "gpt-5.4", name: "GPT-5.4" },
    { provider: "relay-a", modelId: "gpt-5.4", name: "GPT-5.4" },
  ];

  assert.deepEqual(filterModelOptions(options, "QWEN"), [options[0]]);
  assert.deepEqual(filterModelOptions(options, "claude-sonnet"), [options[1]]);
  assert.deepEqual(filterModelOptions(options, "OpenAI"), [options[2]]);
  assert.deepEqual(filterModelOptions(options, " anthropic/claude "), [options[1]]);
  assert.deepEqual(filterModelOptions(options, "Relay-A/GPT"), [options[3]]);
  assert.deepEqual(filterModelOptions(options, "gpt-5.4"), [options[2], options[3]]);
  assert.equal(filterModelOptions(options, "missing").length, 0);
  assert.equal(filterModelOptions(options, "  "), options);
});

test("renders the shared field model selector as a disabled gray control", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelSelector, {
        options: [{ provider: "openai", modelId: "gpt-5.6-sol", name: "GPT-5.6 Sol" }],
        value: null,
        onChange() {},
        onClear() {},
        emptyLabel: "Parent default",
        ariaLabel: "Model override",
        disabled: true,
        variant: "field",
      }),
    ),
  );

  assert.match(html, /aria-label="Model override"/);
  assert.match(html, /disabled=""/);
  assert.match(html, /background:var\(--bg-panel\)/);
  assert.match(html, />Parent default</);
});

test("caps an upward menu to the visible space above its anchor", () => {
  assert.equal(getUpwardMenuMaxHeight(343, 36), 299);
  assert.equal(getUpwardMenuMaxHeight(40, 36), 0);
  // Composer sitting under a 36px top bar with only ~160px of air: a 400px
  // file list would paint through the bar and hide the leading matches.
  assert.equal(getUpwardMenuMaxHeight(200, 36), 156);
  assert.ok(getUpwardMenuMaxHeight(200, 36) < 400);
});

test("reads attached images unchanged, leaving resizing to pi", async () => {
  const originals = {
    FileReader: globalThis.FileReader,
    createImageBitmap: globalThis.createImageBitmap,
  };
  let bitmapCalls = 0;
  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = "data:image/png;base64,ORIGINAL";
      this.onload();
    }
  };
  globalThis.createImageBitmap = async () => {
    bitmapCalls += 1;
    return { width: 6000, height: 4000, close() {} };
  };

  try {
    assert.deepEqual(await readImageFile({ size: 8 * 1024 * 1024, type: "image/png" }, "image/png"), {
      data: "ORIGINAL",
      mimeType: "image/png",
    });
    assert.equal(bitmapCalls, 0);
  } finally {
    globalThis.FileReader = originals.FileReader;
    globalThis.createImageBitmap = originals.createImageBitmap;
  }
});

test("recognizes exact slash commands for one-Enter submission", () => {
  const builtin = { name: "copy", description: "", source: "builtin" };
  assert.equal(isExactSlashCommand("/copy", builtin), true);
  assert.equal(isExactSlashCommand("  /copy  ", builtin), true);
  assert.equal(isExactSlashCommand("/co", builtin), false);
  assert.equal(isExactSlashCommand("/copy extra", builtin), false);
  assert.equal(isExactSlashCommand("/copy", { ...builtin, source: "extension" }), false);
});

test("clears a completed built-in only while its submitted input is unchanged", () => {
  assert.equal(canClearBuiltinCommandInput("/copy", 0, "/copy"), true);
  assert.equal(canClearBuiltinCommandInput("new follow-up", 0, "/copy"), false);
  assert.equal(canClearBuiltinCommandInput("/copy", 1, "/copy"), false);
});

test("locks built-in command submission until it settles", async (t) => {
  t.after(replaceGlobals({ document: { activeElement: {} } }));
  const builtinCommandPendingRef = { current: false };
  const callback = (msg) => runLockedBuiltinCommand(msg, {
    attachedImageCount: 0,
    attachedImagesRef: { current: [] },
    builtinCommandPendingRef,
    builtinCommandFocusRef: { current: null },
    textareaRef: { current: null },
    clearInput() {},
    onBuiltinCommand: async () => new Promise((resolve) => { callback.resolve = resolve; }),
    setBuiltinCommandPending(value) { callback.pendingStates.push(value); },
    valueRef: { current: "/reload" },
    draftKeyRef: { current: "session-a" },
    holdStoredDraft(key) {
      callback.holds.push(key);
      return () => callback.holds.push(`released ${key}`);
    },
  });
  callback.pendingStates = [];
  callback.holds = [];

  const first = callback("/reload");
  assert.deepEqual(callback.pendingStates, [true]);
  assert.equal(await callback("/reload"), true);
  assert.deepEqual(callback.pendingStates, [true]);
  assert.deepEqual(callback.holds, ["session-a"], "a second press takes no second hold");
  callback.resolve({ handled: true });
  assert.equal(await first, true);
  assert.deepEqual(callback.pendingStates, [true, false]);
  assert.deepEqual(callback.holds, ["session-a", "released session-a"]);
});

test("keeps only read-only built-ins available while a run is active", () => {
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/copy"), true);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/session"), true);
  // /side forks the session at file level, so a side question during a long
  // parent run is the primary use case (ADR 0007).
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/side"), true);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/side why did the test fail?"), true);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/compact"), false);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/auto-compact"), false);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/reload"), false);
});

test("a bare /mcp reaches the built-in handler while a run is active", () => {
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/mcp"), true);
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/copy"), true);
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/compact"), false);
  // Subcommands act on the session's connections and are queued like any message.
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/mcp login docs"), false);
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/mcp:1"), false);
  // The built-in list itself is unchanged: /mcp is not one of the composer's built-ins.
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/mcp"), false);
});

test("Enter on pi's built-in /mcp submits it at once; other extension commands still complete first", () => {
  const builtinMcp = { name: "mcp", source: "extension", sourceInfo: { path: "builtin:mcp", source: "builtin", scope: "temporary", origin: "top-level" } };
  const otherMcp = { ...builtinMcp, sourceInfo: { ...builtinMcp.sourceInfo, path: "/ext/mcp.ts" } };
  const copy = { name: "copy", description: "", source: "builtin", availableWhileStreaming: true };
  const compact = { name: "compact", description: "", source: "builtin" };

  assert.equal(submitsSlashCommandOnEnter("/mcp", builtinMcp, false), true);
  assert.equal(submitsSlashCommandOnEnter("/mcp", builtinMcp, true), true);
  assert.equal(submitsSlashCommandOnEnter("/mc", builtinMcp, false), false);
  assert.equal(submitsSlashCommandOnEnter("/mcp", otherMcp, false), false);
  assert.equal(submitsSlashCommandOnEnter("/deploy", { ...otherMcp, name: "deploy" }, false), false);
  // The composer's built-ins keep their rule: typed in full, and while streaming only those allowed then.
  assert.equal(submitsSlashCommandOnEnter("/copy", copy, true), true);
  assert.equal(submitsSlashCommandOnEnter("/compact", compact, false), true);
  assert.equal(submitsSlashCommandOnEnter("/compact", compact, true), false);
  assert.equal(submitsSlashCommandOnEnter("/co", copy, false), false);
});

test("while a run streams, a bare /mcp opens Settings or is queued as before", async () => {
  const run = async (value, handled, { mode = "steer", images = [], references = [] } = {}) => {
    const calls = { builtin: [], prompts: [], steered: [], steered: [], cleared: 0 };
    queueDraft(mode, {
      awaitsAnswer: false,
      value,
      attachedImages: images,
      attachedReferencesRef: { current: references },
      onAudioUnlock() {},
      clearInput() { calls.cleared += 1; },
      onBuiltinCommand: async () => ({ handled }),
      runBuiltinCommand: async (message) => { calls.builtin.push(message); return handled; },
      handleSend: async () => assert.fail("only a ! command is sent"),
      onPromptWithStreamingBehavior: (message, behavior, attached) => calls.prompts.push([message, behavior, attached?.length ?? 0]),
      onSteer: (message) => calls.steered.push(message),
      onFollowUp: (message) => calls.steered.push(message),
    });
    await new Promise((resolve) => setImmediate(resolve));
    return calls;
  };

  // Owned: Settings opened, nothing queued, the handler clears the input itself.
  assert.deepEqual(await run("/mcp", true), { builtin: ["/mcp"], prompts: [], steered: [], cleared: 0 });
  // Another extension's /mcp: queued exactly as before.
  assert.deepEqual(await run("/mcp", false), { builtin: ["/mcp"], prompts: [["/mcp", "steer", 0]], steered: [], cleared: 1 });
  assert.deepEqual(await run("/mcp", false, { mode: "followup" }), { builtin: ["/mcp"], prompts: [["/mcp", "followUp", 0]], steered: [], cleared: 1 });
  // Subcommands and a /mcp with images never reach the handler.
  assert.deepEqual(await run("/mcp login docs", true), { builtin: [], prompts: [["/mcp login docs", "steer", 0]], steered: [], cleared: 1 });
  assert.deepEqual(await run("/mcp", true, { images: [{}] }), { builtin: [], prompts: [["/mcp", "steer", 1]], steered: [], cleared: 1 });
  // The composer's own built-ins are unchanged.
  assert.deepEqual(await run("/copy", true), { builtin: ["/copy"], prompts: [], steered: [], cleared: 0 });
  // A steer or follow-up carries the composer's session chips, even alone.
  const reference = { id: "11111111-2222-3333-4444-555555555555", title: "old chat" };
  const token = "[old chat](#session:11111111-2222-3333-4444-555555555555)";
  assert.deepEqual(await run("see this", false, { references: [reference] }), { builtin: [], prompts: [], steered: [`see this\n\n${token}`], cleared: 1 });
  assert.deepEqual(await run("", false, { mode: "followup", references: [reference] }), { builtin: [], prompts: [], steered: [token], cleared: 1 });
});

test("while an extension's question waits beside a run, no message is queued and the draft stays", async () => {
  // Typed as the answer, it reached the agent as another message.
  const run = async (value, { mode = "steer", images = [], handled = false } = {}) => {
    const calls = [];
    queueDraft(mode, {
      awaitsAnswer: true,
      value,
      attachedImages: images,
      attachedReferencesRef: { current: [] },
      clearInput: () => calls.push("cleared"),
      onBuiltinCommand: async () => ({ handled }),
      runBuiltinCommand: async (message) => { calls.push(`ran ${message}`); return handled; },
      handleSend: async () => calls.push("sent"),
      onPromptWithStreamingBehavior: () => calls.push("queued"),
      onSteer: () => calls.push("queued"),
      onFollowUp: () => calls.push("queued"),
    });
    await new Promise((resolve) => setImmediate(resolve));
    return calls;
  };
  assert.deepEqual(await run("staging first please"), []);
  assert.deepEqual(await run("staging first please", { mode: "followup" }), []);
  assert.deepEqual(await run("like this", { images: [{}] }), []);
  assert.deepEqual(await run("/skill:docx draft it"), []);
  assert.deepEqual(await run("/mcp"), ["ran /mcp"]);
  // A shell command and the composer's own commands are no message to the agent.
  assert.deepEqual(await run("!git log -1"), ["sent"]);
  assert.deepEqual(await run("/copy", { handled: true }), ["ran /copy"]);
});

test("handleSend lets a handled /mcp through while streaming and sends an unowned one when idle", async () => {
  const run = async (value, { isStreaming, handled }) => {
    const calls = { builtin: [], sent: [] };
    await sendDraft({
      value,
      attachedImages: [],
      attachedReferencesRef: { current: [] },
      onAudioUnlock() {},
      isStreaming,
      runBuiltinCommand: async (message) => { calls.builtin.push(message); return handled; },
      clearInput() {},
      onSend: (message) => calls.sent.push(message),
    });
    return calls;
  };
  assert.deepEqual(await run("/mcp", { isStreaming: true, handled: true }), { builtin: ["/mcp"], sent: [] });
  assert.deepEqual(await run("/mcp", { isStreaming: false, handled: true }), { builtin: ["/mcp"], sent: [] });
  assert.deepEqual(await run("/mcp", { isStreaming: false, handled: false }), { builtin: ["/mcp"], sent: ["/mcp"] });
  // Streaming without steer handlers keeps any other message in the composer, as before.
  assert.deepEqual(await run("/mcp login", { isStreaming: true, handled: false }), { builtin: [], sent: [] });
});

test("restores text and base64 images when editing a user message", () => {
  const message = {
    role: "user",
    content: [
      { type: "text", text: "Review this image @src/example.ts " },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
    ],
  };

  assert.equal(getUserMessageText(message), "Review this image @src/example.ts ");
  assert.deepEqual(getUserMessageDraftImages(message), [
    { data: "AQID", mimeType: "image/png" },
  ]);
});

test("restores legacy flat image entries when editing a user message", () => {
  const message = {
    role: "user",
    content: [
      { type: "image", data: "AQID", mimeType: "image/jpeg" },
    ],
  };

  assert.deepEqual(getUserMessageDraftImages(message), [
    { data: "AQID", mimeType: "image/jpeg" },
  ]);
});

test("does not restore a historical message over a pending image attachment", () => {
  assert.equal(canRestoreUserMessage("", 0, 0), true);
  assert.equal(canRestoreUserMessage("", 1, 0), false);
  assert.equal(canRestoreUserMessage("", 0, 1), false);
  assert.equal(canRestoreUserMessage("draft", 0, 0), false);
});

test("restores a cleared submission using the queued React state", () => {
  let value = "failed submission";
  const updates = [
    () => "",
    (current) => mergeRestoredSubmissionText("failed submission", current),
  ];

  for (const update of updates) value = update(value);

  assert.equal(value, "failed submission");
  assert.equal(
    mergeRestoredSubmissionText("failed submission", "new draft"),
    "failed submission\n\nnew draft",
  );
  assert.equal(
    mergeRestoredSubmissionText("failed submission", "failed submission"),
    "failed submission\n\nfailed submission",
  );
});

test("keeps a failed first submission recoverable across a composer remount", () => {
  const image = { data: "AQID", mimeType: "image/png" };
  const restored = mergeRestoredSubmissionDraft(
    "failed submission",
    [image],
    "",
    [],
  );

  assert.deepEqual(restored, {
    value: "failed submission",
    images: [image],
  });
  assert.deepEqual(
    mergeRestoredSubmissionDraft("failed submission", [image], "new draft", []),
    {
      value: "failed submission\n\nnew draft",
      images: [image],
    },
  );
});

test("preserves duplicate image attachments when restoring a submission", () => {
  const image = { data: "AQID", mimeType: "image/png" };
  const restored = mergeRestoredSubmissionDraft("", [image, image], "", [image]);

  assert.deepEqual(restored.images, [image, image, image]);
});

test("moves a provisional new-session draft to the real session key", () => {
  const provisionalKey = "new:/tmp/rekey-test";
  const sessionKey = "session-rekey-test";
  clearDraft(provisionalKey);
  clearDraft(sessionKey);
  setDraft(provisionalKey, { value: "queued while preflight ran", images: [] });

  assert.deepEqual(rekeyDraft(provisionalKey, sessionKey), {
    value: "queued while preflight ran",
    images: [],
  });
  assert.equal(getDraft(provisionalKey), null);
  assert.deepEqual(getDraft(sessionKey), {
    value: "queued while preflight ran",
    images: [],
  });

  clearDraft(sessionKey);
});

test("rekey keeps a synchronously restored draft when React state is still empty", () => {
  const provisionalKey = "new:/tmp/rekey-race";
  const sessionKey = "session-rekey-race";
  clearDraft(provisionalKey);
  clearDraft(sessionKey);
  setDraft(provisionalKey, { value: "restored before state flush", images: [] });

  assert.deepEqual(
    rekeyDraft(provisionalKey, sessionKey, { value: "", images: [] }),
    { value: "restored before state flush", images: [] },
  );
  assert.equal(getDraft(provisionalKey), null);
  assert.deepEqual(getDraft(sessionKey), {
    value: "restored before state flush",
    images: [],
  });

  clearDraft(sessionKey);
});

test("renders compact errors above the input as a wrapping alert", () => {
  const error = "Compaction failed: OpenAI API error (403): <html>request forbidden</html>";
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onCompact() {},
        isStreaming: false,
        compactError: error,
      }),
    ),
  );

  assert.match(html, /role="alert"/);
  assert.match(html, /Compaction failed: OpenAI API error/);
  assert.match(html, /&lt;html&gt;request forbidden&lt;\/html&gt;/);
  assert.match(html, /white-space:pre-wrap/);
  assert.ok(html.indexOf('role="alert"') < html.indexOf("<textarea"));
});

test("a compact error can be dismissed when the composer is given a handler", () => {
  const render = (props) => renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onCompact() {},
        isStreaming: false,
        compactError: "Nothing to compact (session too small)",
        ...props,
      }),
    ),
  );

  assert.match(render({ onDismissCompactError() {} }), /aria-label="Dismiss compaction error"/);
  assert.doesNotMatch(render({}), /Dismiss compaction error/);
});

test("modelSupportsImageInput warns only when modality info is known and lacks image", () => {
  const modelList = [
    { id: "text-only", name: "Text Only", provider: "ollama", input: ["text"] },
    { id: "vision", name: "Vision", provider: "anthropic", input: ["text", "image"] },
    { id: "unknown", name: "Unknown", provider: "custom", input: undefined },
  ];

  assert.equal(modelSupportsImageInput({ provider: "ollama", modelId: "text-only" }, modelList), false);
  assert.equal(modelSupportsImageInput({ provider: "anthropic", modelId: "vision" }, modelList), true);
  // Unknown modality info never blocks the user.
  assert.equal(modelSupportsImageInput({ provider: "custom", modelId: "unknown" }, modelList), true);
  // Model missing from the list is treated as unknown.
  assert.equal(modelSupportsImageInput({ provider: "x", modelId: "missing" }, modelList), true);
  assert.equal(modelSupportsImageInput(null, modelList), true);
  assert.equal(modelSupportsImageInput({ provider: "ollama", modelId: "text-only" }, undefined), true);
});

test("renders image warnings for known text-only defaults without an explicit model selection", () => {
  const draftKey = "new:/tmp/image-warning-default";
  const modelList = [
    { id: "text-only", name: "Text Only", provider: "custom", input: ["text"] },
    { id: "vision", name: "Vision", provider: "custom", input: ["text", "image"] },
    { id: "unknown", name: "Unknown", provider: "custom" },
  ];
  setDraft(draftKey, {
    value: "Describe this image",
    images: [{ data: "aW1hZ2U=", mimeType: "image/png" }],
  });

  try {
    for (const [modelId, warningExpected] of [["text-only", true], ["vision", false], ["unknown", false], [null, false]]) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(ChatInput, {
            onSend() {},
            onAbort() {},
            isStreaming: false,
            isAutoModelSelection: true,
            model: modelId ? { provider: "custom", modelId } : null,
            modelList,
            draftKey,
          }),
        ),
      );

      assert.match(html, /<img/);
      assert.equal(html.includes("Images may not be sent"), warningExpected, `default model: ${modelId}`);
      if (warningExpected) {
        assert.match(html, /The selected model \(Text Only\) does not support image input/);
        assert.ok(html.indexOf('role="alert"') < html.indexOf("<textarea"));
      }
    }
  } finally {
    clearDraft(draftKey);
  }
});

test("selector rows keep the default star and the floating save button in one gutter", async () => {
  const { SelectorRow } = await jiti.import("./SelectorRow.tsx");
  const star = (isDefault) => ({ isDefault, saveLabel: "Save as default", defaultLabel: "Default", onSave: () => {} });
  const row = (props) => renderToStaticMarkup(React.createElement(SelectorRow, {
    active: false,
    onSelect: () => {},
    ...props,
  }, "Alpha"));

  const savable = row({ star: star(false) });
  assert.match(savable, /role="option"/);
  assert.match(savable, /aria-label="Save as default"/);
  // Hidden until hover or focus, but kept out of the row's text by the gutter.
  assert.match(savable, /opacity:0/);
  assert.match(savable, /tabindex="-1"/);
  assert.match(savable, /padding:7px 36px 7px 12px/);
  assert.doesNotMatch(savable, /aria-label="Default"/);

  // The default row shows a static marker in the same spot and no button.
  const saved = row({ star: star(true) });
  assert.match(saved, /role="img" aria-label="Default"/);
  assert.match(saved, /fill="currentColor"/);
  assert.doesNotMatch(saved, /Save as default/);

  const plain = row({});
  assert.doesNotMatch(plain, /Save as default|aria-label="Default"/);
  assert.match(plain, /padding:7px 12px/);
  // Rows without a star still line up with starred ones in the same menu.
  assert.match(row({ gutter: true }), /padding:7px 36px 7px 12px/);

  const active = row({ active: true });
  assert.match(active, /aria-selected="true"/);
  assert.doesNotMatch(active, /border-left/);

  // A keyboard highlight paints the hover's color at once, as its own option id; the current
  // model's mark stays apart.
  const highlighted = row({ highlighted: true, id: "picker-3" });
  assert.match(highlighted, /class="hover-fade is-highlighted"[^>]*background:var\(--bg-hover\)/);
  assert.match(highlighted, /id="picker-3" role="option" aria-selected="false"/);
  assert.match(row({ highlighted: false }), /class="hover-fade"[^>]*background:transparent/);
  assert.match(row({ highlighted: true, active: true }), /background:var\(--bg-selected\)/);
});

test("grows the composer to its text and hides the scrollbar until the text is taller than the box", () => {
  const fake = (value, scrollHeight, clientHeight) => ({
    value,
    style: { height: "", overflowY: "" },
    scrollTop: 0,
    get scrollHeight() { return scrollHeight; },
    clientHeight,
  });

  const empty = fake("", 48, 24);
  autoGrowTextarea(empty);
  assert.equal(empty.style.height, "24px", "an empty box keeps the height CSS gives it, not its placeholder's lines");
  assert.equal(empty.style.overflowY, "hidden", "a wrapped placeholder never scrolls an empty composer");

  const suggestion = { ...fake("", 48, 24), scrollHeight: 48, dataset: { suggestion: "true" } };
  autoGrowTextarea(suggestion);
  assert.equal(suggestion.style.height, "48px", "a suggested message shows whole");

  const oneLine = fake("hi", 24, 24);
  autoGrowTextarea(oneLine);
  assert.equal(oneLine.style.height, "24px");
  assert.equal(oneLine.style.overflowY, "hidden");

  const tall = fake("lots", 320, 24);
  autoGrowTextarea(tall);
  assert.equal(tall.style.height, "200px", "the box caps at 200 px when it cannot resolve its max-height");
  assert.equal(tall.style.overflowY, "auto", "capped text scrolls");
});

test("the composer's cap is the box's resolved max-height: 30% of a tall viewport, 200 px at least", () => {
  // As pi's TUI editor grows to 30% of the terminal's rows. A stand-in with no
  // window (or a max-height that is not a length) falls back to 200 px.
  const fake = (scrollHeight, maxHeight) => ({
    value: "a long draft",
    style: { height: "", overflowY: "" },
    scrollTop: 0,
    get scrollHeight() { return scrollHeight; },
    clientHeight: 24,
    ownerDocument: maxHeight === undefined ? undefined : { defaultView: { getComputedStyle: () => ({ maxHeight }) } },
  });

  const tallWindow = fake(800, "294px");
  autoGrowTextarea(tallWindow);
  assert.equal(tallWindow.style.height, "294px", "a 981 px viewport lets the box grow to 294 px");

  const shortText = fake(120, "294px");
  autoGrowTextarea(shortText);
  assert.equal(shortText.style.height, "120px", "text under the cap still fits its own height");

  const noWindow = fake(800);
  autoGrowTextarea(noWindow);
  assert.equal(noWindow.style.height, "200px");

  const unresolved = fake(800, "none");
  autoGrowTextarea(unresolved);
  assert.equal(unresolved.style.height, "200px");
});

test("a capped composer keeps its scroll while it regrows, so a caret at the end stays visible", () => {
  // As a browser does: an "auto" height fits the whole text, which clamps
  // scrollTop to 0.
  const fake = (value, scrollHeight, clientHeight) => {
    let height = "";
    const ta = {
      value,
      style: {
        overflowY: "",
        get height() { return height; },
        set height(next) { height = next; if (next === "auto") ta.scrollTop = 0; },
      },
      scrollTop: 40,
      get scrollHeight() { return scrollHeight; },
      clientHeight,
    };
    return ta;
  };

  const tall = fake("lots of lines", 320, 24);
  autoGrowTextarea(tall);
  assert.equal(tall.style.height, "200px");
  assert.equal(tall.scrollTop, 40, "the auto-height reset does not leave the box scrolled back to the top");
});

test("a re-wrapped draft keeps a caret at the end visible instead of replaying the old offset", () => {
  // As when a run's Steer / Follow-up / Side-chat buttons narrow the composer:
  // the text wraps taller with no keystroke, so no browser caret scroll comes.
  const ta = {
    value: "many\nlines",
    selectionEnd: "many\nlines".length,
    scrollTop: 158,
    style: { height: "", overflowY: "" },
    get scrollHeight() { return 1075; },
    clientHeight: 200,
  };
  autoGrowTextarea(ta);
  assert.equal(ta.scrollTop, 1075, "an end caret follows the text to its bottom");
});

test("a caret inside the text keeps the scroll it had while the box regrows", () => {
  const ta = {
    value: "many\nlines",
    selectionEnd: 3,
    scrollTop: 158,
    style: { height: "", overflowY: "" },
    get scrollHeight() { return 1075; },
    clientHeight: 200,
  };
  autoGrowTextarea(ta);
  assert.equal(ta.scrollTop, 158, "a mid-text caret cannot be positioned, so the old offset stays");
});

test("a programmatic caret at the end scrolls an overflowing box to its bottom, a mid-text caret does not", () => {
  const fake = (value, selectionEnd, scrollHeight) => ({
    value,
    selectionEnd,
    scrollTop: 0,
    get scrollHeight() { return scrollHeight; },
  });

  const atEnd = fake("many\nlines", 10, 320);
  scrollTextareaCaretIntoView(atEnd);
  assert.equal(atEnd.scrollTop, 320, "a caret at the very end scrolls to the bottom");

  const mid = fake("many\nlines", 3, 320);
  scrollTextareaCaretIntoView(mid);
  assert.equal(mid.scrollTop, 0, "a mid-text caret leaves the scroll alone");
});
