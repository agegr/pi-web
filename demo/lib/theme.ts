export const THEME_OPTIONS = [
  { id: "light", label: "settings.themeLight" },
  { id: "dark", label: "settings.themeDark" },
  { id: "mist", label: "settings.themeMist" },
  { id: "rose", label: "settings.themeRose" },
  { id: "pine", label: "settings.themePine" },
  { id: "auto", label: "settings.themeSystem" },
] as const;

export type ThemePreference = (typeof THEME_OPTIONS)[number]["id"];
export type ResolvedTheme = Exclude<ThemePreference, "auto">;

export function isThemePreference(value: unknown): value is ThemePreference {
  return THEME_OPTIONS.some((option) => option.id === value);
}

export function isDarkTheme(theme: ResolvedTheme): boolean {
  return theme === "dark" || theme === "pine";
}

// Apply the palette before first paint: one the URL asks for (?theme=, which the
// home page passes when it embeds the demo), else the saved one, including when
// storage is blocked.
export const THEME_INIT_SCRIPT = `(function(){var t="auto",ids=${JSON.stringify(THEME_OPTIONS.map((option) => option.id))},q=new URLSearchParams(location.search).get("theme");if(ids.includes(q))t=q;else try{var s=localStorage.getItem("pi-theme");if(ids.includes(s))t=s}catch(e){}if(t==="auto")t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";var r=document.documentElement;r.dataset.theme=t;r.classList.toggle("dark",t==="dark"||t==="pine")})();`;
