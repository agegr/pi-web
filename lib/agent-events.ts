import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ToolOutputDelta } from "./tool-output-delta";
import type { TranscriptNotice } from "./transcript-notices";
import type { AgentMessage, ExtensionUiRequest } from "./types";

// A session's events on both sides of its stream (`GET /api/agent/[id]/events`), as
// discriminated unions. Types only, so client and server share them.
//  - `ServerAgentEvent`: what the session's wrapper hands the server's listeners, which is
//    pi's own session events (a few with a field pi-web adds) and pi-web's events.
//  - `AgentWireEvent`: what the browser parses, which is what `toClientAgentEvent()` makes
//    of a `ServerAgentEvent`.
// Both start from the SDK's `AgentSessionEvent`, so a field pi renames or drops fails the
// typecheck where pi-web reads it.

type SdkEvent<T extends AgentSessionEvent["type"]> = Extract<AgentSessionEvent, { type: T }>;

/** pi's events that never reach the browser. */
export type OmittedSdkEventType = "turn_start" | "turn_end" | "entry_appended" | "bash_execution_update";

/** One event as `AgentSessionWrapper.onEvent()` delivers it. */
export type ServerAgentEvent =
  | Exclude<AgentSessionEvent, { type: "message_end" | "agent_settled" | "tool_execution_start" }>
  /** With the notices pi's TUI shows under the message (`notices.*`, #1265). */
  | (SdkEvent<"message_end"> & { transcriptNotices?: TranscriptNotice[] })
  /** `failed` when the run ended on an error, `subagentsActive` while a subagent may still start a run here. */
  | (SdkEvent<"agent_settled"> & { failed?: true; subagentsActive?: true })
  /** A start replayed to a stream that opened mid-call says how long the call has run. */
  | (SdkEvent<"tool_execution_start"> & { elapsedMs?: number })
  | PiWebAgentEvent;

/** pi's events that `toClientAgentEvent()` passes on unchanged. */
type PassedSdkEvent = Exclude<
  AgentSessionEvent,
  {
    type:
      // Rewritten below.
      | "message_start" | "message_update" | "message_end" | "agent_end" | "agent_settled"
      | "tool_execution_start" | "tool_execution_update" | "tool_execution_end"
      | OmittedSdkEventType;
  }
>;

type SdkAssistantMessageEvent = SdkEvent<"message_update">["assistantMessageEvent"];

/**
 * One step of a streaming reply, without pi's cumulative `partial` snapshot: `message_start`
 * gives the first message, the deltas build it and `message_end` is authoritative (as pi's own
 * JSON/RPC protocol sends it). A tool call's start and deltas carry its id and name once the
 * partial has them.
 */
export type ClientAssistantMessageEvent = SdkAssistantMessageEvent extends infer E
  ? E extends { type: "toolcall_start" | "toolcall_delta" }
    ? Omit<E, "partial"> & { id?: string; toolName?: string }
    : E extends { partial: unknown } ? Omit<E, "partial"> : E
  : never;

export type ClientMessageUpdateEvent = {
  type: "message_update";
  assistantMessageEvent: ClientAssistantMessageEvent;
};

/** A message announced on the stream: a non-assistant `message_start` keeps only its role. */
type AnnouncedMessage = AgentMessage | { role: AgentMessage["role"] };

/** A message pi appended, with the notices pi's TUI shows under it (`notices.*`, #1265). */
export type MessageEndWireEvent = {
  type: "message_end";
  message: AgentMessage;
  transcriptNotices?: TranscriptNotice[];
};

/** A tool call starting. A replayed start says how long it has run (`elapsedMs`). */
export type ToolExecutionStartWireEvent = {
  type: "tool_execution_start";
  toolCallId: string;
  toolName: string;
  /** Set for a call another tool made (a codemode script's), which belongs to its parent's card. */
  parentToolCallId?: string;
  elapsedMs?: number;
};

export type ToolExecutionUpdateWireEvent = {
  type: "tool_execution_update";
  toolCallId: string;
  toolName: string;
  partialResult: unknown;
  parentToolCallId?: string;
  /** On the wire only, where the page asked for it: `partialResult` has no content, and its text is
   *  this change to the last one. `AgentEventConnection` puts it back (lib/tool-output-delta.ts). */
  outputDelta?: ToolOutputDelta;
};

export type ToolExecutionEndWireEvent = {
  type: "tool_execution_end";
  toolCallId: string;
  toolName: string;
  isError?: boolean;
  /** A top-level call's result, which the card shows until the result message arrives. */
  result?: { content: unknown; details?: unknown; usage?: unknown };
  /** pi's measured run time of a top-level call. */
  durationMs?: number;
  parentToolCallId?: string;
};

/** Plannotator plan mode's phase, as its extension reports it; `idle` when off. */
export type PlanModePhase = "idle" | "planning" | "executing";

/** An open Plannotator plan review, as the plugin's session-opened event announces it. */
export type PlanReviewSummary = {
  id: string;
  url: string;
  openedAt: number;
};

/** How a Plannotator review ended: with a decision or without one. */
export type PlanReviewOutcome = "approved" | "submitted" | "closed";
/** Who or what ended a review that closed without a decision. */
export type PlanReviewClosedBy = "reviewer" | "agent" | "stopped" | "error";

/** The events pi-web's server adds to pi's own. */
export type PiWebAgentEvent =
  /** The stream's first event; the server then replays what the session still holds. */
  | { type: "connected"; sessionId: string; isStreaming: boolean; pendingExtensionUiIds: string[] }
  | { type: "heartbeat" }
  /** The session could not start: the stream's last event, and the page stops reconnecting. */
  | { type: "startup_error"; errorMessage: string }
  /** The session's runtime is gone: its owner shut it down, deleted it or the server stops. */
  | { type: "session_ended"; sessionId: string }
  /** An extension command's `ctx.newSession()` opened `newSessionId` for this session: the page goes there, as after a fork. */
  | { type: "session_replaced"; sessionId: string; newSessionId: string }
  | { type: "session_shutdown" }
  /**
   * A prompt sent through the wrapper settled; `failed` when its run ended on an error,
   * `subagentsActive` while a subagent may still run here.
   */
  | { type: "prompt_done"; aborted?: true; failed?: true; subagentsActive?: true }
  | { type: "prompt_error"; errorMessage: string }
  | { type: "extension_error"; extensionPath: string; event: string; error: string }
  /** The entry pi appended for the user message just delivered (#1746). */
  | { type: "user_message_entry"; entryId: string; timestamp: unknown }
  /** The entry pi appended for a tool result with images, which the page loads by it (lib/live-images.ts). */
  | { type: "tool_result_entry"; entryId: string; toolCallId: string }
  /** The output tail of a running `!` command. */
  | { type: "bash_output"; command: string; output: string }
  | { type: "editor_paste"; text: string }
  /** The lines of an extension's `ctx.ui.setFooter()` / `setHeader()` component; `null` once it is gone. */
  | { type: "extension_footer"; lines: string[] | null }
  | { type: "extension_header"; lines: string[] | null }
  | { type: "extension_ui_closed"; id: string }
  /** Plannotator plan mode: whether the plugin serves plan mode here, and its session phase. */
  | { type: "plannotator_plan_mode"; available: boolean; phase: PlanModePhase }
  /** A Plannotator plan review opened (its successor on a replayed stream / a reload). */
  | { type: "plannotator_plan_review_opened"; review: PlanReviewSummary }
  /** The open Plannotator plan review closed: decided, or stopped with the session. */
  | {
    type: "plannotator_plan_review_closed";
    id: string;
    outcome?: PlanReviewOutcome;
    closedBy?: PlanReviewClosedBy;
  }
  | ExtensionUiRequest;

/** One event on a session's stream, as the browser receives it. */
export type AgentWireEvent =
  | PassedSdkEvent
  | ClientMessageUpdateEvent
  | { type: "message_start"; message: AnnouncedMessage }
  | MessageEndWireEvent
  | { type: "agent_end" }
  | { type: "agent_settled"; aborted: boolean; failed?: true; subagentsActive?: true }
  | ToolExecutionStartWireEvent
  | ToolExecutionUpdateWireEvent
  | ToolExecutionEndWireEvent
  | PiWebAgentEvent;
