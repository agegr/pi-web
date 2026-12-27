import type { AgentMessage, LabelEntry, SessionEntry } from "./types";

/** pi's entry labels (`pi.setLabel()`, Shift+L in `/tree`): the label by the id of the entry it marks. */
export type EntryLabels = Record<string, string>;

/**
 * The labels a session has now, or undefined when it has none. pi's `SessionManager` resolves
 * them as it reads the file, in file order: a label entry sets its target's label, so the newest
 * one wins, and an empty one clears it. Reading each target back through `getLabel()` leaves
 * that rule to pi, so the page shows the labels `/tree` shows.
 */
export function readEntryLabels(
  entries: readonly SessionEntry[],
  getLabel: (entryId: string) => string | undefined,
): EntryLabels | undefined {
  let labels: EntryLabels | undefined;
  for (const entry of entries) {
    if (entry.type !== "label") continue;
    const { targetId } = entry as LabelEntry;
    const label = getLabel(targetId);
    if (label) (labels ??= {})[targetId] = label;
  }
  return labels;
}

/**
 * Each message's labels, index for index with `messages`, or undefined when none of them has
 * one. A tool result renders inside its call's card, so its label goes to the assistant message
 * that made the call; one whose call is not loaded keeps its own place, where the minimap still
 * counts it in its turn.
 */
export function labelsByMessage(
  messages: readonly AgentMessage[],
  entryIds: readonly (string | undefined)[],
  labels: EntryLabels | undefined,
): (string[] | undefined)[] | undefined {
  if (!labels) return undefined;
  let byMessage: (string[] | undefined)[] | undefined;
  for (let index = 0; index < messages.length; index++) {
    const entryId = entryIds[index];
    const label = entryId === undefined ? undefined : labels[entryId];
    if (!label) continue;
    const message = messages[index];
    const target = message.role === "toolResult" ? toolCallOwner(messages, index, message.toolCallId) : index;
    byMessage ??= new Array(messages.length).fill(undefined);
    (byMessage[target] ??= []).push(label);
  }
  return byMessage;
}

function toolCallOwner(messages: readonly AgentMessage[], resultIndex: number, toolCallId: string): number {
  for (let index = resultIndex - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== "assistant") continue;
    if (message.content.some((block) => block.type === "toolCall" && block.toolCallId === toolCallId)) return index;
  }
  return resultIndex;
}
