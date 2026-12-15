// An idle session can also end mid-turn if the process exited before
// persisting the next assistant message. Only the active tail qualifies.
export function isInterruptedTail(message?: { role: string; stopReason?: string }): boolean {
  if (!message) return false;
  if (message.role === "user" || message.role === "toolResult") return true;
  return message.role === "assistant"
    && ["aborted", "error", "length", "toolUse"].includes(message.stopReason ?? "");
}
