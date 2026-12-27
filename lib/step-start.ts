import type { AssistantMessage, ToolResultMessage } from "./types";
import { recordedMs } from "./turn-duration";

/**
 * When each of a message's tool calls started (#2134), from what the session file keeps: a
 * result's `timestamp` (when pi created it) and `durationMs` (its `execute()`, pi 1.1).
 *
 * Calls that run in parallel (pi's default `toolExecution`) all start together, but pi creates
 * their result messages only once the whole batch ends (pi-agent-core's `agent-loop.js`,
 * `executeToolCallsParallel`). There `timestamp - durationMs` is right only for the slowest
 * call, and puts every other one later by the difference. A sequential call's result is created
 * as it ends, so it cannot follow the previous result sooner than its own run took; a result
 * that does is part of the previous one's batch, and the batch's calls share its earliest start.
 *
 * A result without `durationMs` (older pi) falls back to the message's `timestamp`, when its
 * request started. A call without a result has no start here.
 */
export function toolCallStartTimes(
  message: Pick<AssistantMessage, "content" | "timestamp">,
  toolResults: ReadonlyMap<string, ToolResultMessage> | undefined,
): Map<string, number> {
  const starts = new Map<string, number>();
  if (!toolResults) return starts;
  const messageStart = recordedMs(message.timestamp);
  let batch: string[] = [];
  let batchStart = Infinity;
  let previousEnd: number | undefined;
  const closeBatch = () => {
    for (const id of batch) starts.set(id, batchStart);
    batch = [];
    batchStart = Infinity;
  };
  for (const block of message.content ?? []) {
    if (block.type !== "toolCall") continue;
    const result = toolResults.get(block.toolCallId);
    if (!result) continue;
    const end = recordedMs(result.timestamp);
    const duration = recordedMs(result.durationMs);
    if (end === undefined || duration === undefined) {
      closeBatch();
      previousEnd = undefined;
      if (messageStart !== undefined) starts.set(block.toolCallId, messageStart);
      continue;
    }
    if (previousEnd === undefined || end - previousEnd >= duration) closeBatch();
    batch.push(block.toolCallId);
    batchStart = Math.min(batchStart, end - duration);
    previousEnd = end;
  }
  closeBatch();
  return starts;
}

/** A step's start as its duration label's title: to the second, with the date on another day. */
export function formatStepStart(ms: number, now: Date = new Date()): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const today = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (today) return time;
  const date = d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
  return `${date} ${time}`;
}
