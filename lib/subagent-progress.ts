import type { SubagentRunInfo } from "./subagents";
import { formatActiveDuration } from "./session-stats-format";
import { shortenText, sliceText } from "./text-cut";

// What `get_subagent_result` says of a run that is still going (#2359): enough to tell a
// working child from a stuck or drifting one, short enough to ask for every few minutes.
// Finished calls are counted, not listed; the text keeps its end, the newest part.
const SUBAGENT_PROGRESS_TEXT_MAX_CHARS = 3_500;
const SUBAGENT_PROGRESS_ARGS_MAX_CHARS = 300;
const SUBAGENT_PROGRESS_RUNNING_TOOLS_MAX = 6;

export interface SubagentActiveTool {
  toolName: string;
  args: unknown;
  elapsedMs: number;
}

export interface SubagentProgress {
  elapsedMs: number;
  /** The run's assistant text so far, without thinking. */
  text: string;
  /** Calls with a result, the failed ones included. */
  completedToolCalls: number;
  failedToolCalls: number;
  activeTools: readonly SubagentActiveTool[];
}

export type RunMessage = { role?: unknown; stopReason?: unknown; content?: unknown; isError?: unknown };

type RunEntry = { type?: unknown; id?: unknown; targetId?: unknown; replacement?: { content?: unknown } | null; message?: RunMessage };

export function messageText(message: RunMessage): string {
  if (!Array.isArray(message.content)) return typeof message.content === "string" ? message.content.trim() : "";
  return message.content
    .map((block: { type?: unknown; text?: unknown }) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("").trim();
}

/**
 * The messages a run appended (entries from `from` on), as pi projects them for the model: a
 * `context_edit` with no replacement drops one (pi's own recovery omits a provider error before
 * its retry and a `length`-truncated draft before its compaction retry), and one with a
 * replacement rewrites its content, the latest edit winning.
 */
export function projectRunMessages(entries: readonly unknown[], from: number): RunMessage[] {
  const runEntries = entries.slice(from) as RunEntry[];
  // An edit always follows its target, so the run's own range holds every edit of its messages.
  const edits = new Map<unknown, RunEntry["replacement"]>();
  for (const entry of runEntries) if (entry?.type === "context_edit") edits.set(entry.targetId, entry.replacement);
  return runEntries.flatMap((entry): RunMessage[] => {
    if (entry?.type !== "message" || !entry.message) return [];
    if (!edits.has(entry.id)) return [entry.message];
    const replacement = edits.get(entry.id);
    if (!replacement) return [];
    const content = typeof replacement.content === "string" ? [{ type: "text", text: replacement.content }] : replacement.content;
    return [{ ...entry.message, content }];
  });
}

export function buildSubagentProgress(input: {
  entries: readonly unknown[];
  from: number;
  activeTools: readonly SubagentActiveTool[];
  elapsedMs: number;
}): SubagentProgress {
  const messages = projectRunMessages(input.entries, input.from);
  const results = messages.filter((message) => message.role === "toolResult");
  return {
    elapsedMs: input.elapsedMs,
    text: messages.filter((message) => message.role === "assistant").map(messageText).filter(Boolean).join("\n\n"),
    completedToolCalls: results.length,
    failedToolCalls: results.filter((message) => message.isError === true).length,
    activeTools: input.activeTools,
  };
}

/** The model-facing text of a running subagent's progress. */
export function subagentProgressText(run: Pick<SubagentRunInfo, "sessionId">, progress: SubagentProgress): string {
  const { text, activeTools } = progress;
  const lines = [
    `Subagent ${run.sessionId} is running (${formatActiveDuration(progress.elapsedMs)}).`,
    `Tool calls: ${progress.completedToolCalls} completed (${progress.failedToolCalls} failed), ${activeTools.length} running.`,
  ];
  for (const tool of activeTools.slice(0, SUBAGENT_PROGRESS_RUNNING_TOOLS_MAX)) {
    lines.push(`- ${tool.toolName} (${formatActiveDuration(tool.elapsedMs)}): ${shortenText(JSON.stringify(tool.args) ?? "", SUBAGENT_PROGRESS_ARGS_MAX_CHARS)}`);
  }
  if (text) {
    const clipped = text.length > SUBAGENT_PROGRESS_TEXT_MAX_CHARS;
    lines.push("", clipped ? "Latest text (earlier text omitted):" : "Text so far:", clipped ? `…${sliceText(text, text.length - SUBAGENT_PROGRESS_TEXT_MAX_CHARS)}` : text);
  }
  return lines.join("\n");
}
