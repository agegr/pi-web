import type { AgentMessage } from "./types";

/**
 * How the transcript's messages split into the pieces ChatWindow renders apart, so that an event
 * renders the piece it changed and not every message loaded: a turn each, and inside a running
 * turn its steps in groups. The keys are remembered (`TranscriptKeys`): a page of older messages
 * landing above a turn, or a step added to it, leaves the pieces already on screen mounted.
 */
export interface TranscriptKeys {
  /** Message key → the key of the turn that starts (or once started) with it. */
  turns: Map<string, string>;
  /** Step message key → the key of the group it was put in. */
  steps: Map<string, string>;
}

export const createTranscriptKeys = (): TranscriptKeys => ({ turns: new Map(), steps: new Map() });

/** Messages `start` up to `end`. */
export interface TranscriptTurn {
  key: string;
  start: number;
  end: number;
  /** Starts at its own anchor (a prompt); false for the tail of a turn whose start is not loaded. */
  anchored: boolean;
  /** Messages outside any turn: never folded. */
  loose: boolean;
}

/** A piece that once began with this message may still go by its key. */
function unusedKey(messageKey: string, used: ReadonlySet<string>): string {
  let key = messageKey;
  while (used.has(key)) key += "+";
  return key;
}

/** The turns of `messageKeys` from `from` on. Loose are those before the first anchor, unless history starts there. */
export function transcriptTurns(
  messageKeys: readonly string[],
  from: number,
  isAnchor: (index: number) => boolean,
  boundaryIndex: number,
  known: TranscriptKeys,
): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  const used = new Set<string>();
  for (let start = from; start < messageKeys.length;) {
    const anchored = isAnchor(start);
    let end = start + 1;
    while (end < messageKeys.length && !isAnchor(end)) end += 1;
    // Rows loaded above the part of the turn already shown join it under its key.
    let key: string | undefined;
    for (let index = start; index < end && key === undefined; index++) {
      const candidate = known.turns.get(messageKeys[index]);
      if (candidate !== undefined && !used.has(candidate)) key = candidate;
    }
    key ??= unusedKey(messageKeys[start], used);
    used.add(key);
    known.turns.set(messageKeys[start], key);
    // The first history page starts at a fixed entry count, so a turn longer than that page
    // begins without its anchor: a turn all the same, not loose messages.
    turns.push({ key, start, end, anchored, loose: !anchored && (start !== 0 || start === boundaryIndex) });
    start = end;
  }
  return turns;
}

/** Steps to a group. Each is a few screens tall at most, and a long run has a few dozen. */
export const STEP_GROUP_SIZE = 32;

/** A step of a run: a reply that calls tools, or a tool's result. The answer that ends a run is none. */
export function isStepMessage(message: AgentMessage): boolean {
  if (message.role === "toolResult") return true;
  return message.role === "assistant" && Array.isArray(message.content)
    && message.content.some((block) => block.type === "toolCall");
}

export interface TranscriptPiece {
  /** The group's key; null for a message on its own. */
  group: string | null;
  start: number;
  end: number;
}

/**
 * Splits a running turn into groups of consecutive steps and messages on their own. A step stays in
 * the group it was first put in, whatever lands before or after it: moved to another, its row would
 * mount again and lose what the reader opened. A message that is no step stays outside, since the
 * run's answer keeps its row when the finished turn folds its steps away.
 */
export function transcriptPieces(
  messages: readonly AgentMessage[],
  messageKeys: readonly string[],
  start: number,
  end: number,
  known: TranscriptKeys,
): TranscriptPiece[] {
  const pieces: TranscriptPiece[] = [];
  const used = new Set<string>();
  let open: TranscriptPiece | null = null;
  for (let index = start; index < end; index++) {
    if (!isStepMessage(messages[index])) {
      pieces.push({ group: null, start: index, end: index + 1 });
      open = null;
      continue;
    }
    const messageKey = messageKeys[index];
    const group = known.steps.get(messageKey);
    if (open && (group === open.group || (group === undefined && open.end - open.start < STEP_GROUP_SIZE))) {
      open.end = index + 1;
    } else {
      open = { group: group !== undefined && !used.has(group) ? group : unusedKey(messageKey, used), start: index, end: index + 1 };
      used.add(open.group!);
      pieces.push(open);
    }
    known.steps.set(messageKey, open.group!);
  }
  return pieces;
}
