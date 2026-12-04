import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ClientMessageUpdateEvent } from "./agent-event-wire";
import type { TranscriptNotice } from "./transcript-notices";
import type { AgentMessage, ExtensionUiRequest } from "./types";

// What a session's event stream (`GET /api/agent/[id]/events`) carries, as one
// discriminated union: pi's own session events as `toClientAgentEvent()` passes
// them on, and the events pi-web adds. Types only, so client and server share it.
// The browser parses the stream into `AgentWireEvent`; the server writes pi-web's
// events as `PiWebAgentEvent` (the wrapper's `emitPiWeb()`, the stream's own
// `write()` in agent-event-stream.ts), so both sides agree on each shape.

/** pi's events that `toClientAgentEvent()` passes on unchanged. */
type PassedSdkEvent = Exclude<
  JsonAgentSessionEvent,
  {
    type:
      // Rewritten below.
      | "message_start" | "message_update" | "message_end" | "agent_end" | "agent_settled"
      | "tool_execution_start" | "tool_execution_update" | "tool_execution_end"
      // Never sent (`OMITTED_EVENT_TYPES`).
      | "turn_start" | "turn_end" | "entry_appended" | "bash_execution_update";
  }
>;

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
  args?: unknown;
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
};

export type ToolExecutionEndWireEvent = {
  type: "tool_execution_end";
  toolCallId: string;
  toolName: string;
  isError?: boolean;
  /** A top-level call's result, which the card shows until the result message arrives. */
  result?: { content: unknown; details?: unknown; usage?: unknown };
  parentToolCallId?: string;
};

/** The events pi-web's server adds to pi's own. */
export type PiWebAgentEvent =
  /** The stream's first event; the server then replays what the session still holds. */
  | { type: "connected"; sessionId: string; isStreaming: boolean; pendingExtensionUiIds: string[] }
  | { type: "heartbeat" }
  /** The session could not start: the stream's last event, and the page stops reconnecting. */
  | { type: "startup_error"; errorMessage: string }
  /** The session's runtime is gone: its owner shut it down, deleted it or the server stops. */
  | { type: "session_ended"; sessionId: string }
  | { type: "session_shutdown" }
  /** A prompt sent through the wrapper settled; `subagentsActive` while a subagent may still run here. */
  | { type: "prompt_done"; aborted?: true; subagentsActive?: true }
  | { type: "prompt_error"; errorMessage: string }
  | { type: "extension_error"; extensionPath: string; event: string; error: string }
  /** The entry pi appended for the user message just delivered (#1746). */
  | { type: "user_message_entry"; entryId: string; timestamp: unknown }
  /** The output tail of a running `!` command. */
  | { type: "bash_output"; command: string; output: string }
  | { type: "editor_paste"; text: string }
  | { type: "extension_ui_closed"; id: string }
  | ExtensionUiRequest;

/** One event on a session's stream, as the browser receives it. */
export type AgentWireEvent =
  | PassedSdkEvent
  | ClientMessageUpdateEvent
  | { type: "message_start"; message: AnnouncedMessage }
  | MessageEndWireEvent
  | { type: "agent_end" }
  | { type: "agent_settled"; aborted: boolean; subagentsActive?: true }
  | ToolExecutionStartWireEvent
  | ToolExecutionUpdateWireEvent
  | ToolExecutionEndWireEvent
  | PiWebAgentEvent;
