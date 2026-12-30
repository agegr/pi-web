import type { SUBAGENT_CONTROL_TOOL_NAMES } from "./subagents";
import type { SessionEntry, SessionMessageEntry, ToolResultMessage } from "./types";

// Spelled out rather than imported: subagents.ts loads the SDK, and this module stays
// importable on its own. The type rejects a name subagents.ts no longer registers.
const SUBAGENT_TOOL_NAMES: ReadonlyArray<typeof SUBAGENT_CONTROL_TOOL_NAMES[number]> = [
  "Agent",
  "get_subagent_result",
  "steer_subagent",
  "stop_subagent",
];

// pi's coding tools, as `CODING_TOOL_NAMES` in rpc-manager.ts lists them.
const CODING_TOOL_NAMES = new Set<string>(["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"]);

// Tools whose result text may authorize a path it mentions: the coding tools and Pi
// Web's subagent tools. Every other result (MCP, codemode, third-party extensions)
// relays text a remote party controls.
const PATH_REPORTING_TOOL_NAMES = new Set<string>([...CODING_TOOL_NAMES, ...SUBAGENT_TOOL_NAMES]);

// The codemode extension's script store (`CODEMODE_STORE_ENTRY_TYPE` in the SDK): values a
// script saved, often straight from MCP results.
const CODEMODE_STORE_ENTRY_TYPE = "codemode-store";

// Content-block provider signatures (`lib/message-signatures.ts`) never render in the chat.
const CONTENT_SIGNATURE_BLOCK_TYPES = new Set<string>(["thinking", "text", "toolCall"]);
const CONTENT_SIGNATURE_KEYS = new Set<string>(["thinkingSignature", "textSignature", "thoughtSignature", "signature"]);

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidSessionId(sessionId: string | null): sessionId is string {
  return !!sessionId && SESSION_ID_RE.test(sessionId);
}

/** A `%` that is no escape, as in "50% done": decodeURIComponent() throws on the whole text. */
const STRAY_PERCENT_RE = /%(?![0-9A-Fa-f]{2})/;

function safeDecode(value: string): string {
  // Prose and program output are full of those, and each throw costs far more than this look.
  if (!value.includes("%") || STRAY_PERCENT_RE.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeSlashes(value: string): string {
  return value.includes("\\") ? value.replace(/\\/g, "/") : value;
}

function isPathChar(ch: string): boolean {
  return /[A-Za-z0-9._~+%@/\\:-]/.test(ch);
}

function hasReferenceBoundaryAfter(text: string, index: number): boolean {
  if (index >= text.length) return true;
  const ch = text[index];
  if (ch === ":") return /\d/.test(text[index + 1] ?? "");
  return !isPathChar(ch);
}

function haystackHasTarget(haystack: string, target: string): boolean {
  let index = haystack.indexOf(target);
  while (index !== -1) {
    const before = index === 0 ? "" : haystack[index - 1];
    const afterIndex = index + target.length;
    if ((index === 0 || !isPathChar(before)) && hasReferenceBoundaryAfter(haystack, afterIndex)) {
      return true;
    }
    index = haystack.indexOf(target, index + 1);
  }
  return false;
}

function haystackReferencesTarget(haystack: string, target: string, fileUrlTarget: string | null): boolean {
  return haystackHasTarget(haystack, target)
    || (fileUrlTarget !== null && haystackHasTarget(haystack, fileUrlTarget));
}

function containsExactPathReference(text: string, target: string, fileUrlTarget: string | null): boolean {
  // Percent-decoding only shortens or preserves length, and `fileUrlTarget` is longer than `target`.
  if (text.length < target.length) return false;
  if (haystackReferencesTarget(normalizeSlashes(text), target, fileUrlTarget)) return true;
  // One check reads every string of the session: text that is the same decoded is searched once,
  // as it is, and never copied.
  const decoded = safeDecode(text);
  return decoded !== text && haystackReferencesTarget(normalizeSlashes(decoded), target, fileUrlTarget);
}

function makePathMatcher(filePath: string): (text: string) => boolean {
  const target = normalizeSlashes(filePath);
  const fileUrlTarget = target.startsWith("/") ? `file://${target}` : null;
  return (text) => containsExactPathReference(text, target, fileUrlTarget);
}

function isSkippedPayloadField(record: Record<string, unknown>, key: string): boolean {
  if (key === "data" && (record.type === "image" || record.type === "base64")) return true;
  return CONTENT_SIGNATURE_KEYS.has(key)
    && typeof record.type === "string"
    && CONTENT_SIGNATURE_BLOCK_TYPES.has(record.type);
}

function collectStrings(value: unknown, match: (text: string) => boolean): boolean {
  if (typeof value === "string") return match(value);
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (collectStrings(item, match)) return true;
    }
    return false;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (isSkippedPayloadField(record, key)) continue;
    if (collectStrings(record[key], match)) return true;
  }
  return false;
}

function recordField(value: unknown, key: string): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * What the result of a tool outside PATH_REPORTING_TOOL_NAMES still authorizes:
 * the file its full output was spilled to, and the arguments of the coding-tool
 * calls it made through `ctx.executeTool()` (the SDK's `nestedCalls` record), the
 * files and commands the run actually operated on. Its other nested calls are left
 * out: script code passes one MCP result straight into the next MCP call without
 * the model reading it, so their arguments are as remote-controlled as the result.
 */
function collectUntrustedToolResultStrings(message: ToolResultMessage, match: (text: string) => boolean): boolean {
  const fullOutputPath = recordField(message.details, "fullOutputPath");
  if (typeof fullOutputPath === "string" && match(fullOutputPath)) return true;
  const nestedCalls = recordField(recordField(message, "nestedCalls"), "calls");
  if (!Array.isArray(nestedCalls)) return false;
  for (const call of nestedCalls) {
    const name = recordField(call, "name");
    if (typeof name === "string" && CODING_TOOL_NAMES.has(name)) {
      if (collectStrings(recordField(call, "arguments"), match)) return true;
    }
  }
  return false;
}

function collectMessageStrings(message: SessionMessageEntry["message"], match: (text: string) => boolean): boolean {
  // Provider input: the prompt sections and every tool's schema, never a link.
  if ((message as { role?: unknown }).role === "system") return false;
  if (message.role === "toolResult" && !PATH_REPORTING_TOOL_NAMES.has(message.toolName ?? "")) {
    return collectUntrustedToolResultStrings(message, match);
  }
  return collectStrings(message, match);
}

function collectEntryStrings(entry: SessionEntry, match: (text: string) => boolean): boolean {
  if (entry.type === "custom" && entry.customType === CODEMODE_STORE_ENTRY_TYPE) return false;
  // Replaces an earlier entry's model context, often with a trimmed tool result. The UI
  // never renders it, so counting it could only re-admit text the rules below refuse.
  if (entry.type === "context_edit") return false;
  if (entry.type === "message") return collectMessageStrings(entry.message, match);
  return collectStrings(entry, match);
}

export function isFilePathReferencedByMessage(
  filePath: string,
  message: SessionMessageEntry["message"] | null | undefined,
): boolean {
  if (!message) return false;
  return collectMessageStrings(message, makePathMatcher(filePath));
}

export function isFilePathReferencedByEntries(filePath: string, entries: readonly SessionEntry[]): boolean {
  const match = makePathMatcher(filePath);
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (collectEntryStrings(entries[index], match)) return true;
  }
  return false;
}

export function isBashOutputPathReferencedByEntries(filePath: string, entries: readonly SessionEntry[]): boolean {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.type === "message" && entry.message.role === "bashExecution" && entry.message.fullOutputPath === filePath) {
      return true;
    }
  }
  return false;
}
