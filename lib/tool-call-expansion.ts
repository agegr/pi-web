/**
 * Remembers which tool-call cards the user has expanded or collapsed, keyed by toolCallId.
 *
 * A streaming assistant message is rendered from the streaming store, then re-rendered
 * from `messages` after `message_end`, and moves into Process details when the run
 * ends. Each of those hops remounts `ToolCallBlock`, and so does the session file's
 * read when the message's key cannot pass to its entry (lib/message-keys.ts), as in
 * a run longer than the first page; otherwise the read keeps the card mounted. Plain
 * component state would collapse a card the user just opened. Keeping the sets
 * outside React lets the remounted card start in its previous state without
 * threading state through every message component.
 *
 * Cards with result images default to expanded; an explicit collapse wins over
 * that default so the user can still fold a screenshot away.
 */
const expandedToolCalls = new Set<string>();
const collapsedToolCalls = new Set<string>();

export function isToolCallExpanded(toolCallId: string | undefined, defaultExpanded = false): boolean {
  if (toolCallId === undefined) return false;
  if (collapsedToolCalls.has(toolCallId)) return false;
  return expandedToolCalls.has(toolCallId) || defaultExpanded;
}

export function isToolCallCollapsed(toolCallId: string | undefined): boolean {
  return toolCallId !== undefined && collapsedToolCalls.has(toolCallId);
}

export function setToolCallExpanded(toolCallId: string | undefined, expanded: boolean): void {
  if (!toolCallId) return;
  if (expanded) {
    expandedToolCalls.add(toolCallId);
    collapsedToolCalls.delete(toolCallId);
  } else {
    collapsedToolCalls.add(toolCallId);
    expandedToolCalls.delete(toolCallId);
  }
}

export function clearExpandedToolCalls(): void {
  expandedToolCalls.clear();
  collapsedToolCalls.clear();
}
