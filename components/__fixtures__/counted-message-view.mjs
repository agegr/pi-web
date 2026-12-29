import { createElement } from "react";

// MessageView's stand-in: notes the entry id of every reply it is asked to render again.
export const rendered = [];

export function MessageView({ message, entryId, onRetry }) {
  rendered.push(entryId ?? message.role);
  return createElement("article", { id: entryId, "data-retry": onRetry ? "" : undefined });
}

export function haveSameRelevantToolEntries(message, before, after) {
  if (message.role !== "assistant") return true;
  return message.content.every((block) => block.type !== "toolCall" || before.get(block.toolCallId) === after.get(block.toolCallId));
}
