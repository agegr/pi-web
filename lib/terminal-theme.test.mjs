import assert from "node:assert/strict";
import test from "node:test";
import {
  nextTerminalThemePreference,
  parseTerminalThemePreference,
  resolveTerminalTheme,
  TERMINAL_THEME_DEFAULT,
  TERMINAL_XTERM_THEMES,
} from "./terminal-theme.ts";

test("the terminal follows the system by default, and parses only valid choices", () => {
  assert.equal(TERMINAL_THEME_DEFAULT, "auto");
  assert.equal(parseTerminalThemePreference("auto"), "auto");
  assert.equal(parseTerminalThemePreference("light"), "light");
  assert.equal(parseTerminalThemePreference("dark"), "dark");
  assert.equal(parseTerminalThemePreference(null), "auto");
  assert.equal(parseTerminalThemePreference("pine"), "auto");
});

test("the terminal theme button cycles system, light and dark", () => {
  assert.equal(nextTerminalThemePreference("auto"), "light");
  assert.equal(nextTerminalThemePreference("light"), "dark");
  assert.equal(nextTerminalThemePreference("dark"), "auto");
});

test("auto takes the system's scheme, while a pinned choice ignores it", () => {
  for (const system of ["light", "dark"]) {
    assert.equal(resolveTerminalTheme("auto", system), system);
    assert.equal(resolveTerminalTheme("light", system), "light");
    assert.equal(resolveTerminalTheme("dark", system), "dark");
  }
});

test("both terminal palettes define every ANSI color", () => {
  const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
  for (const theme of Object.values(TERMINAL_XTERM_THEMES)) {
    for (const name of names) {
      assert.match(theme[name], /^#[0-9a-f]{6}$/);
      assert.match(theme[`bright${name[0].toUpperCase()}${name.slice(1)}`], /^#[0-9a-f]{6}$/);
    }
  }
});
