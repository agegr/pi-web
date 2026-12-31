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

/** `target` as `~/x` when it lies in `homeFolder` (the one the session's cwd is in). */
function homeRelativeTarget(target: string, homeFolder: string | undefined): string | null {
  if (!homeFolder) return null;
  const home = normalizeSlashes(homeFolder);
  const matches = /^[A-Za-z]:\//.test(home)
    ? target.toLowerCase().startsWith(`${home.toLowerCase()}/`)
    : target.startsWith(`${home}/`);
  return matches ? `~${target.slice(home.length)}` : null;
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

const WINDOWS_DRIVE_PATH_RE = /^([A-Za-z]):\/(.*)$/;

/** The spellings `lib/file-links.ts` resolves to `target`: `file://` URLs and, on
 *  Windows, the `/d/…`, `/mnt/d/…`, `/cygdrive/d/…` forms a shell prints. */
function targetSpellings(target: string, windowsDrive: RegExpExecArray | null): string[] {
  if (!windowsDrive) {
    return target.startsWith("/") ? [target, `file://${target}`] : [target];
  }
  const drive = windowsDrive[1].toLowerCase();
  const rest = windowsDrive[2].toLowerCase();
  const slashTarget = `${drive}:/${rest}`;
  const spellings = [slashTarget, `file:///${slashTarget}`];
  if (rest) {
    spellings.push(`/${drive}/${rest}`, `/mnt/${drive}/${rest}`, `/cygdrive/${drive}/${rest}`);
  }
  return spellings;
}

function containsExactPathReference(text: string, filePath: string, homeFolder?: string): boolean {
  const target = normalizeSlashes(filePath);
  const windowsDrive = WINDOWS_DRIVE_PATH_RE.exec(target);
  const foldCase = (value: string) => (windowsDrive ? value.toLowerCase() : value);
  const targets = targetSpellings(target, windowsDrive);
  const tildeTarget = homeRelativeTarget(target, homeFolder);
  if (tildeTarget) targets.push(foldCase(tildeTarget));
  // One check reads every string of the session: text that is the same decoded is searched once,
  // as it is, and never copied.
  const decoded = safeDecode(text);
  const haystacks = decoded === text ? [text] : [text, decoded];

  for (const rawHaystack of haystacks) {
    const haystack = foldCase(normalizeSlashes(rawHaystack));
    for (const t of targets) {
      let index = haystack.indexOf(t);
      while (index !== -1) {
        const before = index === 0 ? "" : haystack[index - 1];
        const afterIndex = index + t.length;
        if ((index === 0 || !isPathChar(before)) && hasReferenceBoundaryAfter(haystack, afterIndex)) {
          return true;
        }
        index = haystack.indexOf(t, index + 1);
      }
    }
  }

  return false;
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  for (const item of Object.values(value)) collectStrings(item, out);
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
function collectUntrustedToolResultStrings(message: ToolResultMessage, out: string[]): void {
  const fullOutputPath = recordField(message.details, "fullOutputPath");
  if (typeof fullOutputPath === "string") out.push(fullOutputPath);
  const nestedCalls = recordField(recordField(message, "nestedCalls"), "calls");
  if (!Array.isArray(nestedCalls)) return;
  for (const call of nestedCalls) {
    const name = recordField(call, "name");
    if (typeof name === "string" && CODING_TOOL_NAMES.has(name)) {
      collectStrings(recordField(call, "arguments"), out);
    }
  }
}

function collectEntryStrings(entry: SessionEntry, out: string[]): void {
  if (entry.type === "custom" && entry.customType === CODEMODE_STORE_ENTRY_TYPE) return;
  // Replaces an earlier entry's model context, often with a trimmed tool result. The UI
  // never renders it, so counting it could only re-admit text the rules below refuse.
  if (entry.type === "context_edit") return;
  if (entry.type === "message") {
    const { message } = entry;
    // Provider input: the prompt sections and every tool's schema, never a link.
    if (message.role === "system") return;
    if (message.role === "toolResult" && !PATH_REPORTING_TOOL_NAMES.has(message.toolName ?? "")) {
      collectUntrustedToolResultStrings(message, out);
      return;
    }
  }
  collectStrings(entry, out);
}

export function isFilePathReferencedByEntries(filePath: string, entries: readonly SessionEntry[], homeFolder?: string): boolean {
  for (const entry of entries) {
    const strings: string[] = [];
    collectEntryStrings(entry, strings);
    if (strings.some((text) => containsExactPathReference(text, filePath, homeFolder))) return true;
  }
  return false;
}

/** The same rules for one message that is not an entry yet: the reply being streamed. */
export function isFilePathReferencedByMessage(
  filePath: string,
  message: SessionMessageEntry["message"] | undefined,
  homeFolder?: string,
): boolean {
  return !!message && isFilePathReferencedByEntries(filePath, [{ type: "message", id: "", parentId: null, timestamp: "", message }], homeFolder);
}

export function isBashOutputPathReferencedByEntries(filePath: string, entries: readonly SessionEntry[]): boolean {
  return entries.some((entry) => (
    entry.type === "message"
    && entry.message.role === "bashExecution"
    && entry.message.fullOutputPath === filePath
  ));
}
