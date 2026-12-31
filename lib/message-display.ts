import { stripAnsi } from "./ansi";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, ThinkingContent, ToolCallContent } from "./types";

interface DisplayOptions {
  isStreaming?: boolean;
}

const THINKING_PREVIEW_SOURCE_CHARS = 4_000;

/** The thinking's first line, without the terminal escapes a model may write (#1753). */
export function getThinkingPreview(thinking: string): string {
  const head = stripAnsi(thinking.trimStart().slice(0, THINKING_PREVIEW_SOURCE_CHARS)).trimStart();
  return head.match(/^[^\r\n]{0,240}/u)?.[0].trimEnd() ?? "";
}

export const THINKING_PIECE_CHARS = 8_000;

/** A piece of a thinking text; `lineBreak`: a "\n" follows it there, left out of the pieces. */
export interface ThinkingPiece {
  text: string;
  lineBreak: boolean;
}

/**
 * Cuts a long thinking text at the first line break past each
 * THINKING_PIECE_CHARS characters, so the expanded block lays it out piece
 * by piece (#1196). The line break at a cut is left out: the block boundary
 * stands in for it. One that ends an empty line is never a cut. A piece with
 * no line break by twice THINKING_PIECE_CHARS is cut there, losing nothing
 * and never splitting a surrogate pair. A cut depends only on the text
 * before it, so while thinking streams only the last piece changes. Text that
 * fits one piece stays one.
 */
export function splitThinkingPieces(thinking: string): ThinkingPiece[] {
  const pieces: ThinkingPiece[] = [];
  let start = 0;
  while (thinking.length - start > THINKING_PIECE_CHARS) {
    const from = start + THINKING_PIECE_CHARS;
    const hardCut = from + THINKING_PIECE_CHARS;
    // Searched up to the hard cut only: an unbroken line is not scanned to
    // its end again for every piece.
    const window = thinking.slice(from, hardCut + 1);
    let found = window.indexOf("\n");
    // Never at a "\n" that ends an empty line: the piece would end in a line
    // break, and a block draws no line for a trailing one, so that empty line
    // would be lost.
    while (found >= 0 && /\n\r?$/.test(thinking.slice(from + found - 2, from + found))) {
      found = window.indexOf("\n", found + 1);
    }
    if (found >= 0) {
      const lineBreak = from + found;
      if (lineBreak === thinking.length - 1) break;
      pieces.push({ text: thinking.slice(start, lineBreak), lineBreak: true });
      start = lineBreak + 1;
    } else if (thinking.length > hardCut) {
      const last = thinking.charCodeAt(hardCut - 1);
      const cut = last >= 0xd800 && last <= 0xdbff ? hardCut - 1 : hardCut;
      pieces.push({ text: thinking.slice(start, cut), lineBreak: false });
      start = cut;
    } else {
      break;
    }
  }
  pieces.push({ text: thinking.slice(start), lineBreak: false });
  return pieces;
}

/**
 * pi's TUI renders a custom message only when `display` is set; `display: false`
 * is how an extension keeps a message for the model alone. The chat skips it too.
 */
export function isHiddenCustomMessage(message: { role?: AgentMessage["role"]; display?: boolean }): boolean {
  return message.role === "custom" && !message.display;
}

/**
 * A user message with no text and no image, which pi's TUI draws nothing for.
 * An extension sends one to start a run with no words of the user's: pi-context-view's
 * `/context` probe, aborted before it reaches the model (#2222).
 */
export function isBlankUserMessage(message: { role?: AgentMessage["role"]; content?: unknown }): boolean {
  const { content } = message;
  if (message.role !== "user") return false;
  if (typeof content === "string") return content.trim() === "";
  return Array.isArray(content)
    && content.every((block) => block?.type === "text" && String(block.text ?? "").trim() === "");
}

/** A message the chat renders nothing for, though it may open a turn. */
export function isHiddenMessage(message: TurnAnchorMessage): boolean {
  return isHiddenCustomMessage(message) || isBlankUserMessage(message);
}

/** A reply that ended normally with nothing in it: the chat, like pi's TUI, shows no line for it. */
export function isEmptyReply({ role, content, stopReason }: TurnAnchorMessage): boolean {
  return role === "assistant" && stopReason === "stop" && Array.isArray(content) && content.length === 0;
}

/**
 * Which of `messages` are a blank user message and the empty reply right after
 * it: a run that said nothing on either side. The chat leaves both out, so they
 * take no turn, no minimap row and no turn number. A blank message the model did
 * answer stays: it opens the answer's turn, hidden.
 */
export function getBlankExchanges(messages: readonly TurnAnchorMessage[]): boolean[] {
  const blank = messages.map(() => false);
  for (let idx = 1; idx < messages.length; idx++) {
    if (isEmptyReply(messages[idx]) && isBlankUserMessage(messages[idx - 1])) blank[idx - 1] = blank[idx] = true;
  }
  return blank;
}

/** The fields turn grouping reads; `stopReason` only on assistant replies. */
export interface TurnAnchorMessage {
  role?: AgentMessage["role"];
  content?: unknown;
  customType?: string;
  display?: boolean;
  stopReason?: string;
}

/**
 * The turn anchors that need no context: a user message, the compaction summary,
 * and a background subagent completion, pi-web's own and @tintinweb/pi-subagents'
 * (a follow-up that triggers a turn; pi-web's is steered into a parent's running
 * run, where it opens a turn as a user's steer does). getTurnAnchors() adds the extension
 * messages that started a run of their own, which only the order shows.
 */
export function isMessageGroupAnchor(message: TurnAnchorMessage): boolean {
  return message.role === "user"
    || (message.role === "custom" && !isHiddenCustomMessage(message) && (
      message.customType === "compaction"
      || message.customType === "pi-web:subagent-notification"
      || message.customType === "subagent-notification"
    ));
}

/** A reply its run ended on: a later reply came from a new run. */
function endsRun(message: TurnAnchorMessage | undefined): boolean {
  return message?.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "aborted");
}

function isConversationMessage(message: TurnAnchorMessage): boolean {
  return message.role === "user" || message.role === "assistant" || message.role === "toolResult";
}

/**
 * Which of `messages` start a displayed turn: isMessageGroupAnchor()'s, plus
 * an extension message that started a run after the previous one had ended
 * (`sendMessage(…, { triggerTurn: true })` while idle, or a follow-up). pi
 * records no trigger flag, so the order tells it: a stretch of other messages
 * (custom messages, `!` commands) after a reply that ended its run (stop, or
 * Stop) and before the next reply. A reply cut at the output limit is
 * continued in the same run, and so is one an error ended, so their stretches
 * stay inside the turn. The stretch's last shown custom message is the
 * anchor; without one its last custom message, which shows nothing (`display:
 * false`), so the turn starts at its process details or answer. A `!` command
 * after the last shown message stays above the anchor, which is then the
 * hidden message after it: between a turn's anchor and its answer the chat
 * renders only replies and custom messages, so the command's card would be
 * gone. A stretch holding an anchor of its own is left as it is.
 *
 * `openTail`: a run is under way, so a stretch at the end opens the turn it
 * answers. The server counts turns with the same function (`countTurnsBefore()`).
 */
export function getTurnAnchors(
  messages: readonly TurnAnchorMessage[],
  options: { openTail?: boolean } = {},
): boolean[] {
  const anchors = messages.map(isMessageGroupAnchor);
  for (let start = 0; start < messages.length;) {
    if (isConversationMessage(messages[start])) {
      start += 1;
      continue;
    }
    let end = start + 1;
    while (end < messages.length && !isConversationMessage(messages[end])) end += 1;
    const next = messages[end];
    const answered = next ? next.role === "assistant" : options.openTail === true;
    if (answered && endsRun(messages[start - 1]) && !anchors.slice(start, end).includes(true)) {
      let anchor = -1;
      for (let idx = end - 1; idx >= start; idx--) {
        if (messages[idx].role !== "custom") {
          // A `!` command: a hidden message below it opens the turn, so its card stays shown.
          if (anchor !== -1) break;
          continue;
        }
        if (anchor === -1) anchor = idx;
        if (!isHiddenCustomMessage(messages[idx])) {
          anchor = idx;
          break;
        }
      }
      if (anchor !== -1) anchors[anchor] = true;
    }
    start = end;
  }
  return anchors;
}

/**
 * Whether the message has a row of its own, one the minimap can scroll to:
 * assistant replies and the anchors that show. A hidden anchor renders nothing.
 */
export function hasTurnRef(message: TurnAnchorMessage, isAnchor: boolean): boolean {
  return message.role === "assistant" || (isAnchor && !isHiddenMessage(message));
}

export function isEmptyThinkingBlock(block: AssistantContentBlock, options: DisplayOptions = {}): block is ThinkingContent {
  return block.type === "thinking" && !block.deferred && !options.isStreaming && block.thinking.trim() === "";
}

export function getDisplayableAssistantBlocks(
  message: AssistantMessage,
  options: DisplayOptions = {},
): AssistantContentBlock[] {
  return (message.content ?? []).filter((block) => !isEmptyThinkingBlock(block, options));
}

export function getAssistantErrorMessage(
  message: AssistantMessage,
  options: DisplayOptions = {},
): string | null {
  if (options.isStreaming || message.stopReason !== "error") return null;
  return message.errorMessage?.trim() || "Unknown provider error";
}

/**
 * A reply cut off by Stop, which pi's TUI marks "Operation aborted" as it ends.
 * Its `errorMessage` is whatever the provider's client threw ("Request aborted",
 * "This operation was aborted", …), so the chat says its own line instead. A
 * tool call it streamed never ran: pi runs no tools after an abort.
 */
export function isAssistantAborted(
  message: AssistantMessage,
  options: DisplayOptions = {},
): boolean {
  return !options.isStreaming && message.stopReason === "aborted";
}

/**
 * A turn that ended on `stopReason: "length"` spent its whole output budget
 * (often on reasoning alone) and produced no final answer; without a notice it
 * looks like a hung session. The copy lives in i18n (`chat.truncatedByOutputLimit`).
 */
export function isAssistantTruncated(
  message: AssistantMessage,
  options: DisplayOptions = {},
): boolean {
  return !options.isStreaming && message.stopReason === "length";
}

/** Text, an image, or a tool call is an answer. Thinking alone is not. */
export function hasAssistantAnswer(message: AssistantMessage): boolean {
  return (message.content ?? []).some((block) => {
    if (block.type === "text") return block.text.trim().length > 0;
    return block.type === "image" || block.type === "toolCall";
  });
}

/**
 * Whether the window still had room when the reply ended, so the output limit it hit
 * was the model's own and compacting would not move it. pi lowers the limit only when
 * the input, a margin (15% of it, at least 4,096 tokens) and the model's limit do not
 * fit: such a reply ends past 85% of the window, or 4,096 tokens short of a small one.
 * The thresholds leave some slack, as pi estimates the input. False while unknown.
 */
export function endedWithContextRoom(message: AssistantMessage, contextWindow: number | undefined): boolean {
  const { usage } = message;
  if (!usage || !contextWindow) return false;
  const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  return tokens > 0 && contextWindow - tokens > Math.max(8_192, contextWindow * 0.2);
}

function isFinalAnswerBlock(block: AssistantContentBlock): boolean {
  return block.type === "text" || block.type === "image";
}

export function splitFinalAssistantBlocks(
  message: AssistantMessage,
  options: DisplayOptions = {},
): { answerBlocks: AssistantContentBlock[]; processBlocks: AssistantContentBlock[] } {
  const blocks = getDisplayableAssistantBlocks(message, options);
  const lastProcessIndex = blocks.findLastIndex((block) => !isFinalAnswerBlock(block));
  if (lastProcessIndex === -1) {
    return { answerBlocks: blocks, processBlocks: [] };
  }
  return {
    answerBlocks: blocks.slice(lastProcessIndex + 1),
    processBlocks: blocks.slice(0, lastProcessIndex + 1),
  };
}

export function countToolCallBlocks(blocks: AssistantContentBlock[]): number {
  return blocks.filter((block): block is ToolCallContent => block.type === "toolCall").length;
}

/**
 * Process details start collapsed only above a real answer: text or an image in
 * the answer the turn shows (null when it shows none). Under an error or
 * truncation notice alone they stay open, since text the turn wrote before its
 * last tool call sits in them and would be hidden (#906).
 */
export function collapsesProcessDetails(answer: AssistantMessage | null): boolean {
  return (answer?.content ?? []).some((block) => (
    block.type === "image" || (block.type === "text" && block.text.trim().length > 0)
  ));
}

/**
 * How many of a running `!` command's last lines show under its card, and how many rows
 * once wrapped: pi's TUI previews `PREVIEW_LINES` (20) and cuts them to as many visual lines.
 */
export const LIVE_OUTPUT_PREVIEW_LINES = 20;

/** A running `!` command's last lines (`LIVE_OUTPUT_PREVIEW_LINES`); the page caps their rows. */
export function liveOutputPreview(output: string): string {
  return output.replace(/\n+$/, "").split("\n").slice(-LIVE_OUTPUT_PREVIEW_LINES).join("\n");
}

/** The messages' summed `usage.cost.total`, as their usage lines show it; undefined when none costs anything. */
export function sumCost(messages: readonly AgentMessage[]): number | undefined {
  let total = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const cost = message.usage?.cost?.total;
    if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) total += cost;
  }
  return total > 0 ? total : undefined;
}
