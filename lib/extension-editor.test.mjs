import assert from "node:assert/strict";
import test from "node:test";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { suggestionAfterCaret } = await jiti.import("./extension-editor.ts");
const { ExtensionUiHost } = await jiti.import("./extension-ui-host.ts");

function host() {
  const events = [];
  const ui = new ExtensionUiHost({
    sessionId: () => "editor",
    cwd: () => "/tmp",
    emit: (event) => events.push(event),
    isAlive: () => true,
    getAllTools: () => [],
    toolNameOfCall: () => undefined,
    nestedToolCall: () => undefined,
    commandScope: () => undefined,
    isCommandsOwnUi: () => false,
    rememberWebCards: false,
  });
  return { ui, context: ui.createExtensionUiContext(), suggestions: () => events.filter((e) => e.type === "extension_editor_suggestion").map((e) => e.text), events };
}

/** Draws grey text in an empty CustomEditor, as pi-next-prompt and its like do. */
function suggesting(state) {
  return (tui, theme, keybindings) => {
    const editor = new CustomEditor(tui, theme, keybindings);
    state.redraw = () => tui.requestRender();
    editor.handleInput = () => { throw new Error("the editor gets no keys"); };
    const render = editor.render.bind(editor);
    editor.render = (width) => {
      const lines = [...render(width)];
      if (state.text) {
        const blank = lines[1].match(/ {3,}$/)[0];
        lines[1] = `${lines[1].slice(0, -blank.length)}\x1b[2m${state.text}\x1b[22m${" ".repeat(blank.length - state.text.length)}`;
      }
      return lines;
    };
    return editor;
  };
}

const drawn = () => new Promise((resolve) => setTimeout(resolve, 150));

test("the text after the caret is the suggestion", () => {
  assert.equal(suggestionAfterCaret(["────", "\x1b[7m \x1b[0m\x1b[2mRun the tests\x1b[22m   ", "────"]), "Run the tests");
  // The caret on the suggestion's first letter, in a box with a prompt sign.
  assert.equal(suggestionAfterCaret(["╭──╮", "│ > \x1b[7mR\x1b[27mun it  │", "╰──╯"]), "Run it");
  assert.equal(suggestionAfterCaret(["────", "\x1b[7m \x1b[0m      ", "──── model ────"]), null);
  assert.equal(suggestionAfterCaret(["│ \x1b[7m \x1b[0m      │"]), null);
  assert.equal(suggestionAfterCaret(["no caret"]), null);
});

test("a suggestion goes on over the rows down to the editor's bottom rule", () => {
  const caret = "\x1b[7m \x1b[0m";
  assert.equal(suggestionAfterCaret(["────", `${caret}First  `, "  second  ", "────", "model"]), "First\nsecond");
  assert.equal(suggestionAfterCaret(["╭──╮", `│ ${caret}First │`, "│ second │", "╰─────╯"]), "First\nsecond");
  assert.equal(suggestionAfterCaret([`> ${caret}First`, "model  12%"]), "First", "no rule: the next row may be a status line");
});

test("an extension's suggestion reaches the page and goes with the extension's own", async () => {
  const { ui, context, suggestions } = host();
  const state = { text: "" };
  const factory = suggesting(state);
  context.setEditorComponent(factory);
  assert.equal(context.getEditorComponent(), factory);
  assert.deepEqual(suggestions(), []);

  state.text = "修好它，然后跑测试";
  state.redraw();
  await drawn();
  assert.equal(ui.getEditorSuggestion(), "修好它，然后跑测试");
  state.text = "";
  state.redraw();
  await drawn();
  assert.deepEqual(suggestions(), ["修好它，然后跑测试", null]);
});

test("a dismissed suggestion stays away until the extension draws another", async () => {
  const { ui, context, suggestions } = host();
  const state = { text: "Go on" };
  context.setEditorComponent(suggesting(state));
  ui.dismissEditorSuggestion("an older one");
  assert.equal(ui.getEditorSuggestion(), "Go on", "a page that had not heard of it does not dismiss it");
  ui.dismissEditorSuggestion("Go on");
  state.redraw();
  await drawn();
  assert.equal(ui.getEditorSuggestion(), null);

  // Cleared for the next run, which ends with the same one.
  for (const text of ["", "Go on"]) {
    state.text = text;
    state.redraw();
    await drawn();
  }
  assert.deepEqual(suggestions(), ["Go on", null, "Go on"]);
});

test("an editor that cannot run here says nothing to the page", (t) => {
  t.mock.method(console, "warn", () => {});
  const { context, events } = host();
  context.setEditorComponent(() => { throw new Error("no terminal"); });
  context.setEditorComponent(() => ({ render: () => { throw new Error("no terminal"); } }));
  assert.deepEqual(events, []);
});

test("a reload takes the editor and its suggestion away", () => {
  const { ui, context, suggestions } = host();
  context.setEditorComponent(suggesting({ text: "Go on" }));
  ui.resetExtensionFrames();
  assert.deepEqual(suggestions(), ["Go on", null]);
  assert.equal(context.getEditorComponent(), undefined);
});
