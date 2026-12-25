// Reading pi's `packages` settings entries: a source string, or an object holding its
// `source` and optional resource lists. Shared by the Plugins API and Plannotator's
// availability check so both read a package entry the same way.

export function packageEntrySource(entry: unknown): string {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const source = (entry as { source?: unknown }).source;
    return typeof source === "string" ? source : "";
  }
  return "";
}

/** Pi's disabled-package shape: an object whose resource lists are all empty. */
export function isDisabledPackageEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const value = entry as Record<string, unknown>;
  return ["extensions", "skills", "prompts", "themes"].every(
    (key) => Array.isArray(value[key]) && (value[key] as unknown[]).length === 0,
  );
}
