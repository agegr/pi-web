import {
  nextTerminalThemePreference,
  parseTerminalThemePreference,
  TERMINAL_THEME_DEFAULT,
  TERMINAL_THEME_STORAGE_KEY,
  type TerminalTheme,
  type TerminalThemePreference,
} from "@/lib/terminal-theme";
import { createStoredChoice } from "./useStoredChoice";
import { useTheme } from "./useTheme";

const storedTheme = createStoredChoice(
  TERMINAL_THEME_STORAGE_KEY,
  parseTerminalThemePreference,
  TERMINAL_THEME_DEFAULT,
);

export function setTerminalTheme(next: TerminalThemePreference): void {
  storedTheme.set(next);
}

/**
 * Every open terminal shares one choice, kept per browser. "auto" takes the
 * light or dark of the app's own theme, which follows the system unless the
 * user picked one, so a dark app on a light system keeps a dark terminal.
 */
export function useTerminalTheme(): {
  preference: TerminalThemePreference;
  theme: TerminalTheme;
  nextPreference: TerminalThemePreference;
} {
  const preference = storedTheme.use();
  const { isDark } = useTheme();
  return {
    preference,
    theme: preference === "auto" ? (isDark ? "dark" : "light") : preference,
    nextPreference: nextTerminalThemePreference(preference),
  };
}
