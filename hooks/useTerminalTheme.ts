import { useSyncExternalStore } from "react";
import {
  nextTerminalThemePreference,
  parseTerminalThemePreference,
  TERMINAL_THEME_DEFAULT,
  TERMINAL_THEME_STORAGE_KEY,
  type TerminalTheme,
  type TerminalThemePreference,
} from "@/lib/terminal-theme";
import { createStoredChoice } from "./useStoredChoice";

const DARK_QUERY = "(prefers-color-scheme: dark)";

const storedTheme = createStoredChoice(
  TERMINAL_THEME_STORAGE_KEY,
  parseTerminalThemePreference,
  TERMINAL_THEME_DEFAULT,
);

export function setTerminalTheme(next: TerminalThemePreference): void {
  storedTheme.set(next);
}

function readSystemTheme(): TerminalTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

function getServerSystemTheme(): TerminalTheme {
  return "light";
}

function subscribeSystemTheme(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

export function useTerminalTheme(): {
  preference: TerminalThemePreference;
  theme: TerminalTheme;
  nextPreference: TerminalThemePreference;
} {
  const preference = storedTheme.use();
  const systemTheme = useSyncExternalStore(subscribeSystemTheme, readSystemTheme, getServerSystemTheme);
  return {
    preference,
    theme: preference === "auto" ? systemTheme : preference,
    nextPreference: nextTerminalThemePreference(preference),
  };
}
