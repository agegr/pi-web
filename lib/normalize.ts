import type { AgentMessage as PiAgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentMessage, AssistantContentBlock, ToolCallContent } from "./types";
import { isRecord } from "./is-record";

function streamingRawInput(block: Record<string, unknown>): string | undefined {
  if (typeof block.rawInput === "string") return block.rawInput;
  if (typeof block.partialJson === "string") return block.partialJson;
  if (typeof block.partialArgs === "string") return block.partialArgs;

  const customInput = isRecord(block.customInput) ? block.customInput : null;
  const property = customInput && typeof customInput.property === "string"
    ? customInput.property
    : null;
  const args = isRecord(block.arguments) ? block.arguments : null;
  return property && args && typeof args[property] === "string"
    ? args[property]
    : undefined;
}

function normalizeToolCallBlock(
  block: unknown,
  options: { includeStreamingRawInput?: boolean } = {},
): ToolCallContent | null {
  if (!isRecord(block) || block.type !== "toolCall") return null;
  const normalized: ToolCallContent = {
    type: "toolCall",
    toolCallId: typeof block.toolCallId === "string" ? block.toolCallId : (typeof block.id === "string" ? block.id : ""),
    toolName: typeof block.toolName === "string" ? block.toolName : (typeof block.name === "string" ? block.name : ""),
    input: typeof block.input === "object" && block.input !== null && !Array.isArray(block.input)
      ? block.input as Record<string, unknown>
      : (typeof block.arguments === "object" && block.arguments !== null && !Array.isArray(block.arguments)
        ? block.arguments as Record<string, unknown>
        : {}),
  };
  const rawInput = options.includeStreamingRawInput ? streamingRawInput(block) : undefined;
  return rawInput === undefined ? normalized : { ...normalized, rawInput };
}

/**
 * A message as pi holds it (a session file's `message` entry, an event's message), or one
 * already in pi-web's display shape. Leaves out the roles pi keeps elsewhere: transcript
 * system messages never render, and branch and compaction summaries are entries of their own.
 */
export type DisplayableMessage =
  | Exclude<PiAgentMessage, { role: "system" | "branchSummary" | "compactionSummary" }>
  | AgentMessage;

function normalizeAssistantToolCalls(
  msg: DisplayableMessage,
  options: { includeStreamingRawInput?: boolean } = {},
): AgentMessage {
  // Non-assistant roles (user, toolResult, bashExecution, custom) are returned
  // unchanged — only assistant messages go through tool-call field normalization.
  if (msg.role !== "assistant") return msg;
  const content: unknown = msg.content;
  // A legacy assistant message whose content is a string: the session reader turns it into a text block.
  if (!Array.isArray(content)) return msg as AgentMessage;
  // pi's tool call (`id`, `name`, `arguments`) becomes the display one; text and thinking blocks are the same in both.
  const normalized = content.map((block: unknown) => normalizeToolCallBlock(block, options) ?? block) as AssistantContentBlock[];
  return { ...msg, content: normalized };
}

export function normalizeToolCalls(msg: DisplayableMessage): AgentMessage {
  return normalizeAssistantToolCalls(msg);
}

export function normalizeStreamingToolCalls(msg: DisplayableMessage): AgentMessage {
  return normalizeAssistantToolCalls(msg, { includeStreamingRawInput: true });
}
