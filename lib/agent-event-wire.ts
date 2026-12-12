import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type {
  AgentWireEvent,
  ClientAssistantMessageEvent,
  OmittedSdkEventType,
  ServerAgentEvent,
  ToolExecutionEndWireEvent,
  ToolExecutionStartWireEvent,
  ToolExecutionUpdateWireEvent,
} from "./agent-events";
import type { AgentSessionLike } from "./pi-types";
import type { ToolResultMessage } from "./types";
import type { ToolClocks } from "./tool-clock";
import { withoutContentSignatures, withoutMessageSignatures } from "./message-signatures";
import { isRecord } from "./is-record";

export type { ClientAssistantMessageEvent, ClientMessageUpdateEvent } from "./agent-events";

/** An event on either side of the stream: the predicates below serve the server and the page. */
type AnyAgentEvent = ServerAgentEvent | AgentWireEvent;

type SdkEvent<T extends AgentSessionEvent["type"]> = Extract<AgentSessionEvent, { type: T }>;
type SdkToolExecutionEvent = Extract<ServerAgentEvent, { type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end" }>;
type SdkAssistantMessageEvent = SdkEvent<"message_update">["assistantMessageEvent"];

/**
 * How often an agent event stream sends `{ type: "heartbeat" }`. It is a data event, not an SSE
 * comment, so the browser's EventSource sees it: a stream silent for a few of these is dead
 * (a half-open connection, a proxy that dropped it), and `AgentEventConnection` reconnects.
 */
export const AGENT_EVENT_HEARTBEAT_MS = 30_000;

/** A reconnect asks for the calls still missing their output before `connected` resets the clocks. */
export function agentEventStreamUrl(
  sessionId: string,
  holder: string,
  { toolClocks, activeToolResults }: { toolClocks: ToolClocks; activeToolResults: ReadonlyMap<string, ToolResultMessage> },
): string {
  let url = `/api/agent/${encodeURIComponent(sessionId)}/events?holder=${encodeURIComponent(holder)}`;
  for (const [id, clock] of toolClocks) {
    // A running shell can already have partial output. A finished parallel
    // sibling with its early result needs no extra copy from history.
    if ("durationMs" in clock && activeToolResults.has(id)) continue;
    const hint = `&pendingTool=${encodeURIComponent(id)}`;
    // A large batch must not make the stream itself fail with HTTP 414.
    if (url.length + hint.length > 4096) break;
    url += hint;
  }
  return url;
}

const OMITTED_EVENT_TYPES: ReadonlySet<string> = new Set<OmittedSdkEventType>([
  "turn_start",
  "turn_end",
  // Carries the whole appended entry (an extension's custom entry, such as a
  // codemode `store()` write, can be 1 MiB), and nothing in the browser reads it.
  "entry_appended",
  // A `!` command's output per chunk: the wrapper sends `bash_output` snapshots instead.
  "bash_execution_update",
]);

function isOmittedEvent(event: ServerAgentEvent): event is Extract<ServerAgentEvent, { type: OmittedSdkEventType }> {
  return OMITTED_EVENT_TYPES.has(event.type);
}

/**
 * How many nested calls a codemode progress snapshot keeps. The script
 * publishes every call made so far each time one starts or finishes, so the
 * bytes on the wire grow with the square of the call count.
 */
export const CODEMODE_SNAPSHOT_CALL_LIMIT = 200;

/**
 * A `tool_execution_*` event for a call that another tool made while it ran
 * (`ctx.executeTool()`, which codemode scripts use). The SDK gives those
 * `parentToolCallId` and ids of the form `<parent>/<n>`; the model never sees
 * them as tool calls, and the parent's own updates already report them.
 */
export function isNestedToolExecutionEvent(event: AnyAgentEvent): boolean {
  return (
    event.type === "tool_execution_start"
    || event.type === "tool_execution_update"
    || event.type === "tool_execution_end"
  ) && typeof event.parentToolCallId === "string" && event.parentToolCallId !== "";
}

/** Keep the newest calls of a codemode snapshot (`details.calls`) and count the rest. */
function truncateCodemodeSnapshot(partialResult: unknown): unknown {
  if (!isRecord(partialResult) || !isRecord(partialResult.details)) return partialResult;
  const calls = partialResult.details.calls;
  if (!Array.isArray(calls) || calls.length <= CODEMODE_SNAPSHOT_CALL_LIMIT) return partialResult;
  return {
    ...partialResult,
    details: {
      ...partialResult.details,
      calls: calls.slice(-CODEMODE_SNAPSHOT_CALL_LIMIT),
      omittedCalls: calls.length - CODEMODE_SNAPSHOT_CALL_LIMIT,
    },
  };
}

export function parallelToolCallIds(content: unknown, agent: Pick<AgentSessionLike["agent"], "toolExecution" | "state">, stopReason?: unknown): Set<string> {
  if (agent.toolExecution !== "parallel" || !Array.isArray(content)
    || stopReason === "length" || stopReason === "error" || stopReason === "aborted") return new Set();
  const calls = content.filter((block): block is { type: "toolCall"; id: string; name: string } =>
    isRecord(block) && block.type === "toolCall" && typeof block.id === "string" && typeof block.name === "string");
  // pi executes the whole batch sequentially if any called tool requires it.
  if (calls.some((call) => agent.state?.tools?.find((tool) => tool.name === call.name)?.executionMode === "sequential")) return new Set();
  return new Set(calls.map((call) => call.id));
}

export function liveToolExecutionEvent(event: ServerAgentEvent, needsEarlyResult: boolean): ServerAgentEvent {
  if (event.type !== "tool_execution_end" || needsEarlyResult || isNestedToolExecutionEvent(event) || !isRecord(event.result)) return event;
  const clientEvent = { ...event };
  delete clientEvent.result;
  return clientEvent;
}

export function toolResultFromExecutionEnd(event: AgentWireEvent): ToolResultMessage | undefined {
  if (event.type !== "tool_execution_end" || isNestedToolExecutionEvent(event)
    || typeof event.toolCallId !== "string" || !isRecord(event.result)
    || !Array.isArray(event.result.content)) return undefined;
  return {
    role: "toolResult",
    toolCallId: event.toolCallId,
    toolName: typeof event.toolName === "string" ? event.toolName : undefined,
    content: event.result.content as ToolResultMessage["content"],
    details: event.result.details,
    usage: event.result.usage as ToolResultMessage["usage"],
    isError: event.isError === true,
    ...(typeof event.durationMs === "number" ? { durationMs: event.durationMs } : {}),
  };
}

/** Early completions and replays carry display fields, never raw structuredContent. Nested calls stay slim. */
function toClientToolExecutionEvent(
  event: SdkToolExecutionEvent,
): ToolExecutionStartWireEvent | ToolExecutionUpdateWireEvent | ToolExecutionEndWireEvent | null {
  const nested = isNestedToolExecutionEvent(event);
  if (event.type === "tool_execution_start") {
    if (!nested) return event;
    return {
      type: "tool_execution_start",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      parentToolCallId: event.parentToolCallId,
    };
  }
  if (event.type === "tool_execution_update") {
    if (nested) return null;
    return {
      type: "tool_execution_update",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      partialResult: event.toolName === "codemode"
        ? truncateCodemodeSnapshot(event.partialResult)
        : event.partialResult,
    };
  }
  return {
    type: "tool_execution_end",
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    isError: event.isError,
    ...(!nested && isRecord(event.result) ? { result: {
      content: event.result.content,
      details: event.result.details,
      usage: event.result.usage,
    } } : {}),
    // pi's measured run time: a card shows it before the result message, which
    // a parallel batch sends only once its last call ends.
    ...(!nested && typeof event.durationMs === "number" ? { durationMs: event.durationMs } : {}),
    ...(nested ? { parentToolCallId: event.parentToolCallId } : {}),
  };
}

function toolCallMetadata(
  event: SdkAssistantMessageEvent,
): { id: string; toolName: string } | null {
  if (
    (event.type !== "toolcall_start" && event.type !== "toolcall_delta")
    || !isRecord(event.partial)
  ) return null;
  const content = event.partial.content;
  const contentIndex = event.contentIndex;
  if (!Array.isArray(content) || typeof contentIndex !== "number") return null;

  // Read as data: a provider's block may name these fields either way.
  const block: unknown = content[contentIndex];
  if (!isRecord(block) || block.type !== "toolCall") return null;
  const id = typeof block.id === "string"
    ? block.id
    : (typeof block.toolCallId === "string" ? block.toolCallId : null);
  const toolName = typeof block.name === "string"
    ? block.name
    : (typeof block.toolName === "string" ? block.toolName : null);
  return id !== null && toolName !== null ? { id, toolName } : null;
}

/**
 * A `message_start` / `message_end` for a transcript system message (prompt and tool loadout).
 * pi's message types name no `system` role, so the role is read as data.
 */
export function isSystemMessageEvent(event: AnyAgentEvent): boolean {
  if (event.type !== "message_start" && event.type !== "message_end") return false;
  const message: unknown = event.message;
  return isRecord(message) && message.role === "system";
}

type ServerMessageEvent = Extract<ServerAgentEvent, { type: "message_start" | "message_end" }>;
type WireMessageEvent = Extract<AgentWireEvent, { type: "message_start" | "message_end" }>;

/**
 * A message event as the stream carries it: pi's own message object, serialized. The page reads
 * it as `lib/types`' display message, which `normalizeToolCalls()` completes.
 */
function wireMessageEvent(event: ServerMessageEvent): WireMessageEvent {
  return event as WireMessageEvent;
}

/** Apply pi-web's event filters plus Pi 0.84's message_update projection. */
export function toClientAgentEvent(event: ServerAgentEvent): AgentWireEvent | null {
  if (isOmittedEvent(event)) return null;
  // Pi >= 0.86 appends the prompt and tool loadout to the transcript as system
  // messages, which the agent loop announces like any message. They carry the
  // whole prompt plus every tool schema and are never rendered, so drop them
  // before they cost the browser bandwidth.
  if (isSystemMessageEvent(event)) return null;
  if (event.type === "message_start" || event.type === "message_end") {
    const message = withoutMessageSignatures(event.message);
    if (message !== event.message) return wireMessageEvent({ ...event, message });
    // The agent loop announces a finished message (a tool result, a delivered
    // user message) with `message_start` and `message_end` back to back. The
    // browser builds only an assistant reply from its start and reads nothing
    // but the role of the others, so their body (an image read's base64) went
    // out twice.
    const body: unknown = event.message;
    if (event.type === "message_start" && isRecord(body) && body.role !== "assistant") {
      return { type: "message_start", message: { role: wireMessageEvent(event).message.role } };
    }
    return wireMessageEvent(event);
  }

  if (event.type === "message_update") {
    let assistantMessageEvent = event.assistantMessageEvent;
    if (!isRecord(assistantMessageEvent)) return null;

    if ("toolCall" in assistantMessageEvent) {
      const toolCall = withoutContentSignatures(assistantMessageEvent.toolCall);
      if (toolCall !== assistantMessageEvent.toolCall) {
        assistantMessageEvent = { ...assistantMessageEvent, toolCall };
      }
    }

    if (!("partial" in assistantMessageEvent)) {
      return { type: "message_update", assistantMessageEvent };
    }

    const metadata = toolCallMetadata(assistantMessageEvent);
    const { partial: _partial, ...deltaEvent } = assistantMessageEvent;
    void _partial;
    const clientEvent: ClientAssistantMessageEvent = metadata ? { ...deltaEvent, ...metadata } : deltaEvent;
    return { type: "message_update", assistantMessageEvent: clientEvent };
  }

  if (
    event.type === "tool_execution_start"
    || event.type === "tool_execution_update"
    || event.type === "tool_execution_end"
  ) return toClientToolExecutionEvent(event);

  if (event.type === "agent_end") return { type: "agent_end" };
  return event;
}

export function isEventIncludedInSnapshot(
  event: ServerAgentEvent,
  snapshot: unknown,
): boolean {
  return snapshot !== undefined
    && (event.type === "message_start" || event.type === "message_update")
    && event.message === snapshot;
}
