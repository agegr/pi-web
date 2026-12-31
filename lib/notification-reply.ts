import { shortenText } from "./text-cut";

/** Longest body of a notification: it shows a line or two, a few opened, and a push payload is capped at 4 KB. */
export const MAX_NOTIFICATION_BODY_CHARS = 160;

/** Read of a reply: enough for the body however much of it is markup. */
const MAX_SOURCE_CHARS = 2000;

interface ReplyLike {
  role: string;
  content?: unknown;
  stopReason?: string;
}

/**
 * How a finished run reads in its notification, from its last message: `failed` when that reply
 * ended on an error (never the provider's words), else `reply`, how the answer begins. Neither when
 * it says nothing. The server and the page's fallback share it: one completion told in two ways
 * must read the same (showBrowserNotification()).
 */
export function runNotice(message: ReplyLike | null | undefined): { failed?: true; reply?: string } {
  if (message?.role !== "assistant") return {};
  if (message.stopReason === "error") return { failed: true };
  const blocks = Array.isArray(message.content) ? message.content as Array<{ type: string; text?: string }> : [];
  // Text before a tool call says what the run was about to do, not what came of it.
  const answer = blocks.slice(blocks.findLastIndex(({ type }) => type === "toolCall") + 1);
  const reply = notificationText(answer.map(({ type, text }) => type === "text" ? text ?? "" : "").join("\n"));
  return reply ? { reply } : {};
}

/** The beginning of a Markdown text on one line, without its markup. */
export function notificationText(markdown: string): string {
  const lines = markdown.trim().slice(0, MAX_SOURCE_CHARS).split("\n").map(plainLine);
  return shortenText(lines.join(" ").replace(/\s+/g, " ").trim(), MAX_NOTIFICATION_BODY_CHARS);
}

function plainLine(line: string): string {
  const text = line.trim().replace(/^(?:>\s*)+/, "");
  // A fence, a rule or a heading's underline, a table's separator row.
  if (/^(?:`{3,}[^`]*|~{3,}.*|=+|[-*_](?:\s*[-*_]){2,}|\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?)$/.test(text)) return "";
  const row = text.startsWith("|") ? text.replace(/\|/g, " ") : text;
  return plainInline(row.replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+/, "• "));
}

function plainInline(text: string): string {
  // Code and escaped characters are literal: set aside while the markup around them goes.
  const literals: string[] = [];
  const keep = (literal: string) => `\0${literals.push(literal) - 1}\0`;
  return text
    .replace(/\0/g, "")
    .replace(/(`+)(.+?)\1|\\([!-/:-@[-`{-~])/g, (_match, _ticks, code: string | undefined, escaped: string) => keep(code?.trim() ?? escaped))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<(https?:[^>\s]+)>/g, "$1")
    .replace(/(\*\*|__|~~)(\S|\S.*?\S)\1/g, "$2")
    .replace(/(^|[^\w*])\*([^\s*]|[^\s*][^*]*[^\s*])\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w_])_([^\s_]|[^\s_][^_]*[^\s_])_(?![\w_])/g, "$1$2")
    .replace(/\0(\d+)\0/g, (_match, index: string) => literals[Number(index)]);
}
