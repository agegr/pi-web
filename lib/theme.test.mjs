import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { DARK_THEMES, LIGHT_THEMES, THEME_INIT_SCRIPT, THEME_OPTIONS, isDarkTheme, isThemePreference, syncThemeColor } from "./theme.ts";

test("first paint restores every palette and falls back to the system for invalid or blocked storage", () => {
  for (const systemDark of [false, true]) {
    for (const stored of [...THEME_OPTIONS.map(({ id }) => id), null, "", "unknown", new Error("Blocked")]) {
      const root = { dataset: {}, classList: { toggle: (name, value) => { root[name] = value; } } };
      runInNewContext(THEME_INIT_SCRIPT, {
        localStorage: { getItem: () => { if (stored instanceof Error) throw stored; return stored; } },
        window: { matchMedia: () => ({ matches: systemDark }) },
        document: { documentElement: root },
      });
      const expected = isThemePreference(stored) && stored !== "auto" ? stored : systemDark ? "dark" : "light";
      assert.equal(root.dataset.theme, expected);
      assert.equal(root.dark, isDarkTheme(expected));
    }
  }
});

test("first paint points the theme-color metas at the saved palette's --bg-panel", () => {
  const metas = [{ content: "#ffffff", setAttribute(name, value) { this[name] = value; } }];
  const root = { dataset: {}, classList: { toggle: (name, value) => { root[name] = value; } } };
  runInNewContext(THEME_INIT_SCRIPT, {
    localStorage: { getItem: () => "pine" },
    window: { matchMedia: () => ({ matches: false }) },
    document: { documentElement: root, querySelectorAll: () => metas },
    getComputedStyle: () => ({ getPropertyValue: (name) => (name === "--bg-panel" ? "#212b28" : "") }),
  });
  assert.equal(root.dataset.theme, "pine");
  assert.deepEqual(metas.map((meta) => meta.content), ["#212b28"]);
});

test("syncThemeColor leaves the metas alone while the stylesheet has no --bg-panel yet", () => {
  const metas = [{ content: "#ffffff", setAttribute(name, value) { this[name] = value; } }];
  globalThis.document = { documentElement: {}, querySelectorAll: () => metas };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  try {
    syncThemeColor();
  } finally {
    delete globalThis.document;
    delete globalThis.getComputedStyle;
  }
  assert.equal(metas[0].content, "#ffffff");
});

test("every palette belongs to exactly one of the light and dark sets", () => {
  const palettes = THEME_OPTIONS.map(({ id }) => id).filter((id) => id !== "auto");
  assert.deepEqual([...LIGHT_THEMES, ...DARK_THEMES].sort(), [...palettes].sort());
  assert.equal(LIGHT_THEMES.some((id) => DARK_THEMES.includes(id)), false);
  assert.ok(LIGHT_THEMES.includes("light") && DARK_THEMES.includes("dark"));
});
