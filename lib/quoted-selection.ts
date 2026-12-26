/**
 * Selected text as a Markdown blockquote, then a blank line to type after. Text
 * from a file is headed by the file's path: unlike the transcript's, the agent
 * may never have read it.
 */
export function buildQuotedSelection(text: string, filePath?: string): string {
  const quote = text.trim().split("\n").map((line) => `> ${line}`).join("\n");
  return `${filePath ? `${filePath}:\n\n` : ""}${quote}\n\n`;
}

/** What goes before a quote inserted after `before`, so the quote starts a paragraph of its own. */
export function quoteSeparator(before: string): string {
  if (!before.trim() || before.endsWith("\n\n")) return "";
  return before.endsWith("\n") ? "\n" : "\n\n";
}

/**
 * Q quotes the selection while the popover offers it, as in DeepWiki (#2073):
 * the letter alone, never typed into a field, so it follows the keyboard layout.
 */
export function isQuoteKey(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
  target: EventTarget | null;
}): boolean {
  if (event.key !== "q" && event.key !== "Q") return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return false;
  const target = event.target as { closest?: (selector: string) => unknown } | null;
  return !target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
}
