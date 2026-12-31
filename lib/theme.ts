// Settings shows these as swatches: System, the light row, the dark row, then a row of three:
// the high-contrast pair and Zenburn.
// The rows line up by hue: each light theme sits above its dark counterpart; Rose and Slate have none.
export const THEME_OPTIONS = [
  { id: "auto", label: "settings.themeSystem", scheme: null },
  { id: "light", label: "settings.themeLight", scheme: "light" },
  { id: "mist", label: "settings.themeMist", scheme: "light" },
  { id: "lilac", label: "settings.themeLilac", scheme: "light" },
  { id: "sand", label: "settings.themeSand", scheme: "light" },
  { id: "rose", label: "settings.themeRose", scheme: "light" },
  { id: "dark", label: "settings.themeDark", scheme: "dark" },
  { id: "pine", label: "settings.themePine", scheme: "dark" },
  { id: "dusk", label: "settings.themeDusk", scheme: "dark" },
  { id: "ember", label: "settings.themeEmber", scheme: "dark" },
  { id: "slate", label: "settings.themeSlate", scheme: "dark" },
  { id: "contrast-light", label: "settings.themeContrastLight", scheme: "light" },
  { id: "contrast-dark", label: "settings.themeContrastDark", scheme: "dark" },
  { id: "zenburn", label: "settings.themeZenburn", scheme: "dark" },
] as const;

export type ThemePreference = (typeof THEME_OPTIONS)[number]["id"];
export type ResolvedTheme = Exclude<ThemePreference, "auto">;

export const LIGHT_THEMES: readonly ResolvedTheme[] = THEME_OPTIONS.flatMap((option) => (option.scheme === "light" ? [option.id] : []));
export const DARK_THEMES: readonly ResolvedTheme[] = THEME_OPTIONS.flatMap((option) => (option.scheme === "dark" ? [option.id] : []));

export function isThemePreference(value: unknown): value is ThemePreference {
  return THEME_OPTIONS.some((option) => option.id === value);
}

export function isDarkTheme(theme: ResolvedTheme): boolean {
  return DARK_THEMES.includes(theme);
}

// The viewport's theme-color metas only follow prefers-color-scheme, so an installed PWA
// keeps the system scheme's title bar after a switch. Point them at --bg-panel (the top
// bar's color) whenever the palette is applied.
export function syncThemeColor(): void {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return;
  const color = getComputedStyle(document.documentElement).getPropertyValue("--bg-panel").trim();
  if (!color) return;
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute("content", color));
}

// Apply the saved palette before first paint, including when storage is blocked.
export const THEME_INIT_SCRIPT = `(function(){var t="auto";try{var s=localStorage.getItem("pi-theme");if(${JSON.stringify(THEME_OPTIONS.map((option) => option.id))}.includes(s))t=s}catch(e){}if(t==="auto")t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";var r=document.documentElement;r.dataset.theme=t;r.classList.toggle("dark",${JSON.stringify(DARK_THEMES)}.includes(t));try{var c=getComputedStyle(r).getPropertyValue("--bg-panel").trim();if(c){var m=document.querySelectorAll('meta[name="theme-color"]');for(var i=0;i<m.length;i++)m[i].setAttribute("content",c)}}catch(e){}})();`;
