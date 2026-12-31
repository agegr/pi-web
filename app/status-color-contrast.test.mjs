import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DARK_THEMES, LIGHT_THEMES } from "../lib/theme.ts";

// Status text (--danger / --warning / --success) and a diff's changed lines must read in
// every theme: WCAG AA (4.5:1) on the surfaces they sit on, and a changed line's text on
// its tint over them. e2e/themes.mjs checks the body text against the live page.
const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The top-level rules (not those inside @media or @supports), in source order. */
function topLevelRules(source) {
  const rules = [];
  let depth = 0;
  let start = 0;
  let selector = "";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") {
      if (depth === 0) {
        selector = source.slice(start, index).trim();
        start = index + 1;
      }
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        if (!selector.startsWith("@")) rules.push({ selectors: selector.split(",").map((part) => part.trim()), body: source.slice(start, index) });
        start = index + 1;
      }
    }
  }
  return rules;
}

const RULES = topLevelRules(css);

// The selectors that set a palette's custom properties, with their specificity.
function matchSpecificity(selector, theme, dark) {
  if (selector === ":root") return 10;
  if (selector === "html.dark") return dark ? 11 : null;
  if (selector === `[data-theme="${theme}"]`) return 10;
  if (selector === `html[data-theme="${theme}"]`) return 11;
  return null;
}

function themeVariables(theme) {
  const dark = DARK_THEMES.includes(theme);
  const matched = [];
  RULES.forEach((rule, order) => {
    const specificity = Math.max(-1, ...rule.selectors.map((selector) => matchSpecificity(selector, theme, dark) ?? -1));
    if (specificity >= 0) matched.push({ specificity, order, body: rule.body });
  });
  matched.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  const variables = {};
  for (const { body } of matched) {
    for (const [, name, value] of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) variables[name] = value.trim();
  }
  return variables;
}

function parseColor(value) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((digit) => digit + digit).join("") : hex[1];
    return { rgb: digits.match(/../g).map((part) => parseInt(part, 16)), alpha: 1 };
  }
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(value);
  if (rgba) return { rgb: rgba.slice(1, 4).map(Number), alpha: rgba[4] === undefined ? 1 : Number(rgba[4]) };
  throw new Error(`Unsupported color: ${value}`);
}

function over(top, bottom) {
  return bottom.map((channel, index) => top.rgb[index] * top.alpha + channel * (1 - top.alpha));
}

function contrast(a, b) {
  const luminance = (rgb) => {
    const [r, g, bl] = rgb.map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const SURFACES = ["bg", "bg-panel", "tool-bg", "assistant-bg"];
const DIFF_TINTS = { danger: "diff-removed-bg", success: "diff-added-bg" };

for (const theme of [...LIGHT_THEMES, ...DARK_THEMES]) {
  test(`${theme}: status colors and diff lines meet WCAG AA`, () => {
    const variables = themeVariables(theme);
    for (const status of ["danger", "warning", "success"]) {
      const text = parseColor(variables[status]).rgb;
      for (const surface of SURFACES) {
        const background = parseColor(variables[surface]).rgb;
        const plain = contrast(text, background);
        assert.ok(plain >= 4.5, `--${status} on --${surface}: ${plain.toFixed(2)}:1`);
        const tint = DIFF_TINTS[status];
        if (!tint) continue;
        const tinted = contrast(text, over(parseColor(variables[tint]), background));
        assert.ok(tinted >= 4.5, `--${status} on --${tint} over --${surface}: ${tinted.toFixed(2)}:1`);
      }
    }
  });
}

/** A mark's background, `color-mix(in srgb, var(--x) N%, transparent)`, as a translucent color. */
function markColor(selector, variables) {
  const rule = RULES.find((candidate) => candidate.selectors.includes(selector));
  assert.ok(rule, selector);
  const [, name, percent] = /background-color:\s*color-mix\(in srgb, var\(--([\w-]+)\) ([\d.]+)%, transparent\)/.exec(rule.body);
  const color = parseColor(variables[name]);
  return { rgb: color.rgb, alpha: color.alpha * Number(percent) / 100 };
}

// A changed word is marked by a stronger tint over its line's own: the line's text must still read
// on it, and the mark must be told from the line around it.
for (const theme of [...LIGHT_THEMES, ...DARK_THEMES]) {
  test(`${theme}: a diff line's changed words stand out and their text meets WCAG AA`, () => {
    const variables = themeVariables(theme);
    const text = parseColor(variables.text).rgb;
    for (const [selector, tint] of [[".diff-word-added", "diff-added-bg"], [".diff-word-removed", "diff-removed-bg"]]) {
      for (const surface of SURFACES) {
        const line = over(parseColor(variables[tint]), parseColor(variables[surface]).rgb);
        const marked = over(markColor(selector, variables), line);
        const ratio = contrast(text, marked);
        assert.ok(ratio >= 4.5, `--text on ${selector} over --${tint} over --${surface}: ${ratio.toFixed(2)}:1`);
        const step = contrast(marked, line);
        assert.ok(step >= 1.15, `${selector} against its line over --${surface}: ${step.toFixed(2)}:1`);
      }
    }
  });
}

// The selected session row is marked by its fill alone (no accent bar), so a light theme's is
// a step past --bg-selected; its title, its time and a run's spinner must still read on it.
for (const theme of [...LIGHT_THEMES, ...DARK_THEMES]) {
  test(`${theme}: the selected session row stands out and its text meets WCAG AA`, () => {
    const variables = themeVariables(theme);
    const resolve = (name) => {
      const reference = /^var\(--([\w-]+)\)$/.exec(variables[name]);
      return reference ? resolve(reference[1]) : parseColor(variables[name]).rgb;
    };
    const fill = resolve("bg-selected-row");
    for (const text of ["text", "text-muted", "text-dim", "accent"]) {
      const ratio = contrast(resolve(text), fill);
      assert.ok(ratio >= 4.5, `--${text} on --bg-selected-row: ${ratio.toFixed(2)}:1`);
    }
    const panel = resolve("bg-panel");
    assert.ok(contrast(fill, panel) > contrast(resolve("bg-hover"), panel), "the selected row must stand out more than a hovered one");
  });
}

// The tokens only help where they are used: status text, an icon's stroke and a border take
// them, never a literal red, amber or green, which reads on one background and not another
// (a light green on white is 1.7:1). Backgrounds keep their own colors: white text sits on a
// red button, and a light token there would not read. Categorical palettes (the terminal's
// ANSI colors, the favicon badge, the reasoning-level scale) are not status.
test("status text, strokes and borders take the tokens, not literal colors", async () => {
  const { readdirSync } = await import("node:fs");
  const STATUS_HEX = /#(?:4ade80|22c55e|16a34a|10b981|34d399|f87171|ef4444|dc2626|b91c1c|f59e0b|fbbf24|d97706|ca8a04|d6a84b|eab308)\b/i;
  const USE = /\b(?:color|stroke|borderColor|border(?:Top|Bottom|Left|Right)?)\b\s*[:=]|\b(?:hover:|focus-visible:)?(?:text|border|stroke)-\[#/;
  const offenders = [];
  for (const dir of ["components", "hooks", "lib"]) {
    for (const name of readdirSync(new URL(`../${dir}/`, import.meta.url))) {
      if (!/\.(?:tsx?|css)$/.test(name) || /\.test\./.test(name)) continue;
      const lines = readFileSync(new URL(`../${dir}/${name}`, import.meta.url), "utf8").split("\n");
      lines.forEach((line, index) => {
        if (STATUS_HEX.test(line) && USE.test(line) && !/background/.test(line)) offenders.push(`${dir}/${name}:${index + 1}`);
      });
    }
  }
  assert.deepEqual(offenders, []);
});
