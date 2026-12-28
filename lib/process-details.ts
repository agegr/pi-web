import type { MessageKey, Translate } from "./i18n/types";
import { formatTurnDuration } from "./turn-duration";
import type { CacheMissSummary } from "./transcript-notices";
import { toolInputPreview } from "./tool-fields";
import { isApplyPatchToolName, isEditToolName, isWriteToolName } from "./tool-names";
import { collapsesProcessDetails, isAssistantAborted } from "./message-display";
import type { AgentMessage, AssistantMessage, AssistantContentBlock, ToolCallContent } from "./types";

/** Stopping a run is intentional. Keep its work in Steps, even without an
 * answer. Errors and truncation without an answer stay visible inline (#906).
 * A tool-use segment cut off by a user steer has no final answer object but
 * belongs to the same run; its steps stay in Steps too. */
export function opensInSteps(answer: AssistantMessage | null, finalMessage: AssistantMessage | null = answer): boolean {
  return collapsesProcessDetails(answer)
    || Boolean(finalMessage && (isAssistantAborted(finalMessage) || finalMessage.stopReason === "toolUse"));
}

/** What a turn's process details summarize, folded in the transcript and in the side panel. */
export interface ProcessDetailsMeta {
  messageCount: number;
  toolCallCount: number;
  durationMs?: number;
  cost?: number;
  cacheMisses?: CacheMissSummary;
}

/**
 * The summary of a turn's process details as separate strings, so each keeps
 * its own direction (`<bdi>`) and a count never lands beside the cost.
 */
export function processDetailsParts(meta: ProcessDetailsMeta, t: Translate): string[] {
  const parts = [`${meta.messageCount} ${t(meta.messageCount === 1 ? "chat.message" : "chat.messages")}`];
  if (meta.toolCallCount > 0) {
    parts.push(`${meta.toolCallCount} ${t(meta.toolCallCount === 1 ? "chat.toolCall" : "chat.toolCalls")}`);
  }
  if (meta.durationMs !== undefined) parts.push(t("chat.turnDuration", { time: formatTurnDuration(meta.durationMs) }));
  if (meta.cost !== undefined) parts.push(`$${meta.cost.toFixed(4)}`);
  return parts;
}

/** The newest non-empty thinking block of one message, if it has any. */
function lastThinking(content: readonly AssistantContentBlock[] | undefined): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (let index = content.length - 1; index >= 0; index -= 1) {
    const block = content[index];
    if (block.type === "thinking" && block.thinking.trim().length > 0) return block.thinking;
  }
  return undefined;
}

/**
 * The newest committed thought of a run (`messages[from..to)`), for the line's
 * preview under a folded running turn: the last non-empty thinking block, as Pi
 * Roam's run line shows while a run goes on.
 */
export function newestThoughtText(messages: readonly AgentMessage[], from: number, to: number): string | undefined {
  for (let index = Math.min(to, messages.length) - 1; index >= Math.max(0, from); index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") continue;
    const thought = lastThinking(message.content);
    if (thought !== undefined) return thought;
  }
  return undefined;
}

/**
 * What the streaming reply says for the run preview: whether it has words yet
 * (which end the thought preview, as the answer streams below), and its newest thought.
 */
export function streamingPreview(message: { content?: readonly AssistantContentBlock[] } | null | undefined): { hasText: boolean; thought?: string } {
  const content = message?.content;
  if (!Array.isArray(content)) return { hasText: false };
  const hasText = content.some((block) => block.type === "text" && block.text.trim().length > 0);
  return { hasText, thought: lastThinking(content) };
}

interface StepKeys {
  running: MessageKey;
  done: MessageKey;
}

const GENERIC_STEP: StepKeys = { running: "chat.stepRunning", done: "chat.stepRan" };
const COMMAND_STEP: StepKeys = { running: "chat.stepRunning", done: "chat.stepRan" };
const READ_STEP: StepKeys = { running: "chat.stepReading", done: "chat.stepRead" };
const WRITE_STEP: StepKeys = { running: "chat.stepWriting", done: "chat.stepWrote" };
const EDIT_STEP: StepKeys = { running: "chat.stepEditing", done: "chat.stepEdited" };
const SEARCH_STEP: StepKeys = { running: "chat.stepSearching", done: "chat.stepSearched" };

/** The words of one step of a going run, as Pi Roam's run line names it. */
export interface RunStepText {
  key: MessageKey;
  detail?: string;
}

/** A tool call's kind's words and its object (command, path or query) for the run line. */
function stepTextOf(block: ToolCallContent, running: boolean): RunStepText {
  const name = block.toolName;
  const lower = name.toLowerCase();
  const preview = toolInputPreview(block.input, null, name).trim();
  let keys: StepKeys = GENERIC_STEP;
  let detail: string;
  if (lower === "bash" || lower === "powershell") {
    keys = COMMAND_STEP;
    detail = preview || name;
  } else if (isEditToolName(name) || isApplyPatchToolName(name)) {
    keys = EDIT_STEP;
    detail = preview || name;
  } else if (isWriteToolName(name)) {
    keys = WRITE_STEP;
    detail = preview || name;
  } else if (lower === "read" || lower === "ls" || lower === "read_file" || lower.endsWith("_read")) {
    keys = READ_STEP;
    detail = preview || name;
  } else if (lower === "grep" || lower === "find" || lower === "search") {
    keys = SEARCH_STEP;
    detail = preview || name;
  } else {
    detail = preview ? `${name} ${preview}` : name;
  }
  return { key: running ? keys.running : keys.done, detail };
}

/**
 * The newest step of a going run, as Pi Roam's run line rolls through them:
 * the latest tool call (running when its id is in `runningToolIds`, finished
 * otherwise, as a finished call shows "Ran …" while the run goes on), else the
 * newest committed thought, else "Working…". Text before a call is a note, not
 * a step, here as in Pi Roam's run line.
 */
export function currentRunStep(messages: readonly AgentMessage[], from: number, to: number, runningToolIds: ReadonlySet<string> = new Set()): RunStepText {
  for (let index = Math.min(to, messages.length) - 1; index >= Math.max(0, from); index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (let blockIndex = message.content.length - 1; blockIndex >= 0; blockIndex -= 1) {
      const block = message.content[blockIndex];
      if (block.type === "toolCall") return stepTextOf(block, runningToolIds.has(block.toolCallId));
      if (block.type === "thinking" && block.thinking.trim().length > 0) return { key: "chat.stepThought" };
    }
  }
  return { key: "chat.stepWorking" };
}
