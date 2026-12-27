import type { ITheme } from "@xterm/xterm";

/** The terminal's resolved palette. */
export type TerminalTheme = "dark" | "light";

/** The terminal's own choice: follow the system's colour scheme, or pin one palette. */
export type TerminalThemePreference = "auto" | TerminalTheme;

export const TERMINAL_THEME_STORAGE_KEY = "pi-web:terminal-theme";
export const TERMINAL_THEME_DEFAULT: TerminalThemePreference = "auto";

export function parseTerminalThemePreference(raw: string | null): TerminalThemePreference {
  return raw === "auto" || raw === "light" || raw === "dark" ? raw : TERMINAL_THEME_DEFAULT;
}

/** The preference the header's theme button switches to. */
export function nextTerminalThemePreference(preference: TerminalThemePreference): TerminalThemePreference {
  if (preference === "auto") return "light";
  if (preference === "light") return "dark";
  return "auto";
}

/** Auto resolves to the system's scheme; a pinned preference ignores it. */
export function resolveTerminalTheme(preference: TerminalThemePreference, system: TerminalTheme): TerminalTheme {
  return preference === "auto" ? system : preference;
}

// Keep the backgrounds in step with --terminal-bg in app/globals.css.
export const TERMINAL_XTERM_THEMES: Record<TerminalTheme, ITheme> = {
  dark: {
    background: "#111318", foreground: "#d7dce5", cursor: "#60a5fa",
    selectionBackground: "#365b8a",
    black: "#1d222b", red: "#f87171", green: "#4ade80", yellow: "#facc15",
    blue: "#60a5fa", magenta: "#c084fc", cyan: "#22d3ee", white: "#e5e7eb",
    brightBlack: "#6b7280", brightRed: "#fca5a5", brightGreen: "#86efac",
    brightYellow: "#fde047", brightBlue: "#93c5fd", brightMagenta: "#d8b4fe",
    brightCyan: "#67e8f9", brightWhite: "#ffffff",
  },
  // ANSI white and bright white stay grey so text meant for a dark screen remains readable.
  light: {
    background: "#fbfbfc", foreground: "#24292f", cursor: "#2563eb",
    cursorAccent: "#fbfbfc", selectionBackground: "#bfd7fb",
    black: "#24292f", red: "#cf222e", green: "#116329", yellow: "#7d4e00",
    blue: "#0969da", magenta: "#8250df", cyan: "#1b7c83", white: "#6e7781",
    brightBlack: "#57606a", brightRed: "#a40e26", brightGreen: "#1a7f37",
    brightYellow: "#633c01", brightBlue: "#218bff", brightMagenta: "#a475f9",
    brightCyan: "#3192aa", brightWhite: "#8c959f",
  },
};
