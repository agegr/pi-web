import { isRecord } from "./is-record";

/** pi's tools whose `details.truncation` is the whole truncation result, the kept text included. */
const TRUNCATING_TOOLS: ReadonlySet<string> = new Set(["bash", "powershell", "read", "grep", "find", "ls"]);

function firstText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const block: unknown = content.find((item) => isRecord(item) && item.type === "text");
  return isRecord(block) && typeof block.text === "string" ? block.text : null;
}

/**
 * A built-in tool's `details` without what the same result already says. Browser copies only: the
 * session file, the model and exports keep pi's own object.
 *
 * - Cut output is in the result twice, as its text (plus a notice) and as `truncation.content`,
 *   up to 50 KB each. The counts beside it stay.
 * - An `edit` carries its change as a unified `patch` and as the `diff` pi's TUI draws. A card
 *   draws the patch, and the diff only where there is none.
 */
export function withoutRepeatedDetails(toolName: unknown, content: unknown, details: unknown): unknown {
  if (typeof toolName !== "string" || !isRecord(details)) return details;

  if (toolName === "edit") {
    if (typeof details.patch !== "string" || details.patch === "" || !Object.hasOwn(details, "diff")) return details;
    const { diff: _diff, ...rest } = details;
    void _diff;
    return rest;
  }

  if (!TRUNCATING_TOOLS.has(toolName) || !isRecord(details.truncation)) return details;
  const kept = details.truncation.content;
  if (typeof kept !== "string" || kept === "" || !firstText(content)?.startsWith(kept)) return details;
  const { content: _content, ...truncation } = details.truncation;
  void _content;
  return { ...details, truncation };
}

/** `withoutRepeatedDetails()` for a stored or finished tool result message; any other message as it is. */
export function withoutRepeatedToolDetails<T>(message: T): T {
  if (!isRecord(message) || message.role !== "toolResult") return message;
  const details = withoutRepeatedDetails(message.toolName, message.content, message.details);
  return details === message.details ? message : { ...message, details } as T;
}
