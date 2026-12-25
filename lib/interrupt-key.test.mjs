import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_INTERRUPT_KEYS, isInterruptKey, parseKeyId, setInterruptKeys } from "./interrupt-key.ts";

const press = (key, modifiers = {}) => ({ key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...modifiers });

function withKeys(t, ...keys) {
  setInterruptKeys(keys);
  t.after(() => setInterruptKeys(DEFAULT_INTERRUPT_KEYS));
}

test("Escape alone stops the run by default", () => {
  assert.equal(isInterruptKey(press("Escape")), true);
  assert.equal(isInterruptKey(press("Enter")), false);
  assert.equal(isInterruptKey(press("c", { ctrlKey: true })), false);
});

test("a binding matches its modifiers exactly, letters by either case", (t) => {
  withKeys(t, "ctrl+shift+x", "super+.", "f8");
  assert.equal(isInterruptKey(press("X", { ctrlKey: true, shiftKey: true })), true);
  assert.equal(isInterruptKey(press("x", { ctrlKey: true })), false);
  assert.equal(isInterruptKey(press(".", { metaKey: true })), true);
  assert.equal(isInterruptKey(press(".")), false);
  assert.equal(isInterruptKey(press("F8")), true);
  assert.equal(isInterruptKey(press("Escape")), false);
});

test("the shift that types a symbol is not a modifier of its own", (t) => {
  withKeys(t, "ctrl+?");
  assert.equal(isInterruptKey(press("?", { ctrlKey: true, shiftKey: true })), true);
});

test("Option types a character on macOS, AltGr on Windows", (t) => {
  withKeys(t, "alt+x", "ctrl+alt+q");
  assert.equal(isInterruptKey({ ...press("≈", { altKey: true }), code: "KeyX" }), true);
  // Ctrl+Alt+Q with AltGr is the @ of a German keyboard.
  assert.equal(isInterruptKey({ ...press("@", { ctrlKey: true, altKey: true }), code: "KeyQ" }), false);
});

test("a key that types or edits never stops the run", (t) => {
  withKeys(t, "x", "shift+x", "enter", "space", "backspace");
  for (const event of [press("x"), press("X", { shiftKey: true }), press("Enter"), press(" "), press("Backspace")]) {
    assert.equal(isInterruptKey(event), false, event.key);
  }
});

test("Ctrl+C copies a selection and stops the run without one", (t) => {
  withKeys(t, "ctrl+c");
  const originals = [globalThis.document, globalThis.HTMLTextAreaElement];
  t.after(() => { [globalThis.document, globalThis.HTMLTextAreaElement] = originals; });
  globalThis.HTMLTextAreaElement = class { selectionStart = 0; selectionEnd = 0; };
  const field = new globalThis.HTMLTextAreaElement();
  let isCollapsed = true;
  globalThis.document = { activeElement: null, getSelection: () => ({ isCollapsed }) };

  assert.equal(isInterruptKey(press("c", { ctrlKey: true })), true);
  isCollapsed = false;
  assert.equal(isInterruptKey(press("c", { ctrlKey: true })), false);
  // The composer's own selection decides while it has the focus.
  globalThis.document.activeElement = field;
  assert.equal(isInterruptKey(press("c", { ctrlKey: true })), true);
  field.selectionEnd = 3;
  assert.equal(isInterruptKey(press("c", { ctrlKey: true })), false);
});

test("reads pi's key syntax and refuses the rest", () => {
  assert.deepEqual(parseKeyId("ctrl++"), { key: "+", ctrl: true, shift: false, alt: false, super: false });
  assert.equal(parseKeyId("esc").key, "Escape");
  assert.equal(parseKeyId("pageUp").key, "PageUp");
  for (const id of ["", "ctrl+", "ctrl+ctrl+x", "cmd+x", "Escape", "f13", "toString"]) assert.equal(parseKeyId(id), null, id);
});
