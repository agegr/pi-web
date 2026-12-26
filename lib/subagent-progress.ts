import type { SubagentRunInfo } from "./subagents";
import { formatActiveDuration } from "./session-stats-format";
import { formatCodemodeDuration } from "./codemode-view";
import { isRecord } from "./is-record";

// A running subagent's progress snapshot (#2359), built from its session entries and the
// wrapper's read-only active-tool view. Bounds are explicit so a long run cannot hand the
// parent session its whole history: the latest assistant text, status/elapsed and tool counts
// are always kept, and older finished-tool details are dropped first.
export const SUBAGENT_PROGRESS_MAX_CHARS = 12_000;
export const SUBAGENT_PROGRESS_ASSISTANT_MAX_CHARS = 3_500;
export const SUBAGENT_PROGRESS_TOOL_ARGS_MAX_CHARS = 300;
export const SUBAGENT_PROGRESS_TOOL_RESULT_MAX_CHARS = 600;
export const SUBAGENT_PROGRESS_RECENT_TOOLS_MAX = 8;
export const SUBAGENT_PROGRESS_RECENT_TOOLS_MAX_CHARS = 4_500;
export const SUBAGENT_PROGRESS_RUNNING_TOOLS_MAX = 6;
const SUBAGENT_PROGRESS_TOOL_NAME_MAX_CHARS = 80;

export interface SubagentActiveToolExecution {
  toolName: string;
  args: unknown;
  elapsedMs: number;
}

export interface SubagentProgressRunningTool {
  toolName: string;
  /** JSON arguments, clipped to `SUBAGENT_PROGRESS_TOOL_ARGS_MAX_CHARS`. */
  args: string;
  elapsedMs: number;
}

export interface SubagentProgressTool {
  toolName: string;
  /** JSON arguments, clipped to `SUBAGENT_PROGRESS_TOOL_ARGS_MAX_CHARS`. */
  args: string;
  isError: boolean;
  /** Text result summary, clipped to `SUBAGENT_PROGRESS_TOOL_RESULT_MAX_CHARS`. */
  result?: string;
}

export interface SubagentProgress {
  status: SubagentRunInfo["status"];
  elapsedMs: number;
  assistantText?: string;
  completedToolCalls: number;
  failedToolCalls: number;
  /** Newest running tools last; at most `SUBAGENT_PROGRESS_RUNNING_TOOLS_MAX`. */
  runningTools: SubagentProgressRunningTool[];
  omittedRunningTools?: number;
  /** Newest first; older completed calls beyond the count/char budget are omitted. */
  recentTools: SubagentProgressTool[];
  omittedRecentTools?: number;
}

interface RunMessageLike {
  role?: unknown;
  content?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  isError?: unknown;
}

function clipHead(text: string, max: number): string {
  if (text.length <= max) return text;
  const suffix = `… (${text.length} chars)`;
  if (max <= suffix.length) return text.slice(0, Math.max(0, max));
  let end = max - suffix.length;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${text.slice(0, Math.max(0, end))}${suffix}`;
}

/** Keep the tail (the latest text) and say how much earlier text was left out. */
function clipTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const prefix = `… (${text.length} chars, earlier text omitted)\n`;
  if (prefix.length >= max) return text.slice(text.length - max);
  let start = text.length - (max - prefix.length);
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  return `${prefix}${text.slice(start)}`;
}

function formatArguments(args: unknown): string {
  if (args === undefined) return "{}";
  try {
    const json = JSON.stringify(args);
    if (typeof json === "string") return json;
  } catch {
    // Fall through to a string form for circular or otherwise unserializable arguments.
  }
  try {
    return String(args);
  } catch {
    return "[unserializable arguments]";
  }
}

/** Read the run's messages as pi projects them: apply context edits (replacement or omission). */
function projectRunMessages(entries: readonly unknown[], from: number): RunMessageLike[] {
  const runEntries = entries.slice(Math.max(0, from));
  const edits = new Map<unknown, unknown>();
  for (const entry of runEntries) {
    if (isRecord(entry) && entry.type === "context_edit") edits.set(entry.targetId, entry.replacement);
  }
  const messages: RunMessageLike[] = [];
  for (const entry of runEntries) {
    if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) continue;
    const message = entry.message as RunMessageLike;
    if (message.role !== "assistant" && message.role !== "toolResult") continue;
    if (!edits.has(entry.id)) {
      messages.push(message);
      continue;
    }
    const replacement = edits.get(entry.id);
    // No replacement omits the entry from model context, as pi projects it.
    if (!isRecord(replacement)) continue;
    messages.push({ ...message, content: replacement.content });
  }
  return messages;
}

function assistantTextOf(messages: readonly RunMessageLike[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    let text = "";
    if (typeof message.content === "string") {
      text = message.content;
    } else if (Array.isArray(message.content)) {
      for (const block of message.content) {
        // Only text blocks: thinking blocks are private reasoning, never part of the progress text.
        if (isRecord(block) && block.type === "text" && typeof block.text === "string") text += block.text;
      }
    }
    text = text.trim();
    if (text) parts.push(text);
  }
  return parts.join("\n\n");
}

function toolResultSummary(content: unknown): string {
  if (typeof content === "string") return content.replace(/\s+/g, " ").trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") parts.push("[image]");
  }
  return parts.join("\n").replace(/\s+/g, " ").trim();
}

function toolNameOf(value: unknown): string {
  return typeof value === "string" && value ? value : "tool";
}

export interface BuildSubagentProgressInput {
  status: SubagentRunInfo["status"];
  entries: readonly unknown[];
  /** Entry index where this run was dispatched; earlier runs' messages are excluded. */
  from: number;
  activeTools: readonly SubagentActiveToolExecution[];
  elapsedMs: number;
}

function buildRecentTools(completed: readonly { toolName: string; args: unknown; isError: boolean; result: string }[]) {
  const recentTools: SubagentProgressTool[] = [];
  let usedChars = 0;
  for (let index = completed.length - 1; index >= 0; index -= 1) {
    if (recentTools.length >= SUBAGENT_PROGRESS_RECENT_TOOLS_MAX) break;
    const call = completed[index];
    const toolName = clipHead(toolNameOf(call.toolName), SUBAGENT_PROGRESS_TOOL_NAME_MAX_CHARS);
    const args = clipHead(formatArguments(call.args), SUBAGENT_PROGRESS_TOOL_ARGS_MAX_CHARS);
    const result = call.result ? clipHead(call.result, SUBAGENT_PROGRESS_TOOL_RESULT_MAX_CHARS) : undefined;
    const cost = toolName.length + args.length + (result?.length ?? 0) + 64;
    if (recentTools.length > 0 && usedChars + cost > SUBAGENT_PROGRESS_RECENT_TOOLS_MAX_CHARS) break;
    recentTools.push({ toolName, args, isError: call.isError, ...(result ? { result } : {}) });
    usedChars += cost;
  }
  return recentTools;
}

/**
 * Build a bounded, read-only snapshot of one running subagent from entries appended since
 * `from` and active top-level tool executions. Nothing here reads or changes run state.
 */
export function buildSubagentProgress(input: BuildSubagentProgressInput): SubagentProgress {
  const messages = projectRunMessages(input.entries, input.from);
  const assistant = assistantTextOf(messages);
  const assistantText = assistant ? clipTail(assistant, SUBAGENT_PROGRESS_ASSISTANT_MAX_CHARS) : undefined;

  const calls = new Map<string, { toolName: string; args: unknown }>();
  const completed: Array<{ toolName: string; args: unknown; isError: boolean; result: string }> = [];
  for (const message of messages) {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!isRecord(block) || block.type !== "toolCall" || typeof block.id !== "string") continue;
        calls.set(block.id, { toolName: toolNameOf(block.name), args: block.arguments });
      }
      continue;
    }
    if (message.role !== "toolResult") continue;
    const toolCallId = typeof message.toolCallId === "string" ? message.toolCallId : "";
    const call = calls.get(toolCallId);
    completed.push({
      toolName: toolNameOf(message.toolName ?? call?.toolName),
      args: call?.args,
      isError: message.isError === true,
      result: toolResultSummary(message.content),
    });
  }

  const running = input.activeTools.map((tool) => ({
    toolName: clipHead(toolNameOf(tool.toolName), SUBAGENT_PROGRESS_TOOL_NAME_MAX_CHARS),
    args: clipHead(formatArguments(tool.args), SUBAGENT_PROGRESS_TOOL_ARGS_MAX_CHARS),
    elapsedMs: Number.isFinite(tool.elapsedMs) ? Math.max(0, Math.round(tool.elapsedMs)) : 0,
  }));
  const omittedRunningTools = Math.max(0, running.length - SUBAGENT_PROGRESS_RUNNING_TOOLS_MAX);
  const runningTools = running.slice(-SUBAGENT_PROGRESS_RUNNING_TOOLS_MAX);
  const recentTools = buildRecentTools(completed);

  return {
    status: input.status,
    elapsedMs: Number.isFinite(input.elapsedMs) ? Math.max(0, Math.round(input.elapsedMs)) : 0,
    ...(assistantText ? { assistantText } : {}),
    // Completed includes failed calls; failed is the subset whose result errored.
    completedToolCalls: completed.length,
    failedToolCalls: completed.filter((call) => call.isError).length,
    runningTools,
    ...(omittedRunningTools > 0 ? { omittedRunningTools } : {}),
    recentTools,
    ...(completed.length > recentTools.length ? { omittedRecentTools: completed.length - recentTools.length } : {}),
  };
}

/** The model-facing text of a running subagent's progress snapshot. */
export function subagentProgressText(run: SubagentRunInfo, progress: SubagentProgress): string {
  const runningCount = progress.runningTools.length + (progress.omittedRunningTools ?? 0);
  const lines = [
    `Subagent ${run.sessionId} is ${progress.status}.`,
    `Elapsed: ${formatActiveDuration(progress.elapsedMs)}.`,
    `Tool calls: ${progress.completedToolCalls} completed (${progress.failedToolCalls} failed), ${runningCount} running.`,
  ];
  if (progress.runningTools.length > 0) {
    lines.push("Running tools:");
    for (const tool of progress.runningTools) {
      lines.push(`- ${tool.toolName} (${formatCodemodeDuration(tool.elapsedMs)}): ${tool.args}`);
    }
    if (progress.omittedRunningTools) lines.push(`(${progress.omittedRunningTools} more running tool(s) omitted)`);
  }
  if (progress.assistantText) {
    lines.push("", "Recent assistant text:", progress.assistantText);
  }
  if (progress.recentTools.length > 0) {
    lines.push("", "Recent completed tools (newest first):");
    for (const tool of progress.recentTools) {
      lines.push(`- ${tool.toolName}(${tool.args})${tool.isError ? " [failed]" : ""}${tool.result ? ` => ${tool.result}` : ""}`);
    }
    if (progress.omittedRecentTools) {
      lines.push(`(${progress.omittedRecentTools} earlier completed tool call(s) omitted)`);
    }
  }
  lines.push("", "Progress snapshot only, not the final result. The completion report arrives on its own when the subagent finishes.");
  const text = lines.join("\n");
  return text.length <= SUBAGENT_PROGRESS_MAX_CHARS ? text : clipHead(text, SUBAGENT_PROGRESS_MAX_CHARS);
}
