import assert from "node:assert/strict";
import test from "node:test";
import { toTerminalKeyData } from "./terminal-input.ts";
import { applyTerminalModifiers, NO_TERMINAL_MODIFIERS, terminalExtraKeySequence } from "./terminal-extra-keys.ts";
import { parseKey } from "@earendil-works/pi-tui";

const keyEvent = (key, ctrlKey = false) => ({ key, ctrlKey, altKey: false, metaKey: false, shiftKey: false });

test("custom panels receive the same control characters as terminal extra keys", () => {
  for (const key of [" ", "/", "-"]) {
    const sequence = toTerminalKeyData(keyEvent(key, true));
    assert.equal(sequence, applyTerminalModifiers(key, { ctrl: true, alt: false }));
    assert.equal(typeof sequence, "string");
  }
  assert.equal(parseKey(toTerminalKeyData(keyEvent(" ", true))), "ctrl+space");
});

test("a custom panel's extra keys send what pi's TUI reads from a terminal", () => {
  // pi-tui never turns on application cursor mode, so the panel sends normal-mode
  // sequences, the same as a hardware key through toTerminalKeyData.
  const names = {
    Escape: "escape", Tab: "tab", Home: "home", End: "end", PageUp: "pageUp", PageDown: "pageDown",
    ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  };
  for (const [key, name] of Object.entries(names)) {
    const sequence = terminalExtraKeySequence(key, NO_TERMINAL_MODIFIERS, false);
    assert.equal(sequence, toTerminalKeyData(keyEvent(key)));
    assert.equal(parseKey(sequence), name);
  }
  const ctrl = { ctrl: true, alt: false };
  assert.equal(terminalExtraKeySequence("ArrowDown", ctrl, false), toTerminalKeyData(keyEvent("ArrowDown", true)));
  assert.equal(parseKey(terminalExtraKeySequence("ArrowDown", ctrl, false)), "ctrl+down");
  assert.equal(parseKey(terminalExtraKeySequence("ArrowUp", { ctrl: false, alt: true }, false)), "alt+up");
  assert.equal(parseKey(applyTerminalModifiers("c", ctrl)), "ctrl+c");
});
