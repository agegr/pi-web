import { useSyncExternalStore } from "react";
import {
  nextTerminalThemePreference,
  parseTerminalThemePreference,
  resolveTerminalTheme,
  TERMINAL_THEME_DEFAULT,
  TERMINAL_THEME_STORAGE_KEY,
  type TerminalTheme,
  type TerminalThemePreference,
} from "@/lib/terminal-theme";
import { createStoredChoice } from "./useStoredChoice";

const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

const theme = createStoredChoice(TERMINAL_THEME_STORAGE_KEY, parseTerminalThemePreference, TERMINAL_THEME_DEFAULT);

export function setTerminalTheme(next: TerminalThemePreference): void {
  theme.set(next);
}

function readSystemTheme(): TerminalTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  return window.matchMedia(DARK_SCHEME_QUERY).matches ? "dark" : "light";
}

function subscribeSystemTheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(DARK_SCHEME_QUERY);
  media.addEventListener("change", onChange);
  // Some browsers delay or miss scheme events while backgrounded (see useTheme).
  window.addEventListener("focus", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    media.removeEventListener("change", onChange);
    window.removeEventListener("focus", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

function getServerSystemTheme(): TerminalTheme {
  return "light";
}

/** Every open terminal shares one choice, kept per browser. */
export function useTerminalTheme(): {
  preference: TerminalThemePreference;
  theme: TerminalTheme;
  nextPreference: TerminalThemePreference;
} {
  const preference = theme.use();
  const systemTheme = useSyncExternalStore(subscribeSystemTheme, readSystemTheme, getServerSystemTheme);
  return {
    preference,
    theme: resolveTerminalTheme(preference, systemTheme),
    nextPreference: nextTerminalThemePreference(preference),
  };
}
