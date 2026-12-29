import { splitFinalAssistantBlocks } from "./message-display";
import type { AgentMessage, AssistantMessage } from "./types";

const LINE_HEIGHT = 22;
const LINE_CHARS = 90;
/** Fewer messages than this all render at once. */
const TAIL_FIRST_MIN_MESSAGES = 12;

function textHeight(content: unknown): number {
  const texts = typeof content === "string" ? [content]
    : Array.isArray(content) ? content.flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text as string] : [])) : [];
  let lines = 0;
  for (const text of texts) {
    lines += text.length / LINE_CHARS;
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) lines += 0.5;
  }
  return lines * LINE_HEIGHT;
}

/**
 * Where to start the first render of a transcript that opens at its end: far enough up to fill
 * `height` pixels, by a rough and low guess at what each message takes. The rest renders right
 * after the first paint. A finished turn is taken whole, as only its answer shows; a running one
 * (`live`) shows every step, so it may start inside.
 */
export function transcriptTailStart(messages: readonly AgentMessage[], from: number, isAnchor: (index: number) => boolean, live: boolean, height: number): number {
  if (messages.length - from <= TAIL_FIRST_MIN_MESSAGES) return from;
  let filled = 0;
  let answered = false;
  let inLiveTurn = live;
  for (let index = messages.length - 1; index > from; index--) {
    const message = messages[index];
    if (message.role === "user") filled += textHeight(message.content);
    else if (message.role === "assistant" && inLiveTurn) {
      filled += textHeight(message.content) + message.content.filter((block) => block.type === "toolCall").length * LINE_HEIGHT;
      if (filled >= height) return index;
    } else if (message.role === "assistant" && !answered) {
      const { answerBlocks } = splitFinalAssistantBlocks(message as AssistantMessage);
      filled += textHeight(answerBlocks);
      answered = answerBlocks.length > 0;
    }
    if (!isAnchor(index)) continue;
    if (filled >= height) return index;
    answered = false;
    inLiveTurn = false;
  }
  return from;
}
