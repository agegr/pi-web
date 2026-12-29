// Session file entries are pi's own (the SDK's session-manager types): what `SessionManager`
// reads and writes, raw. The message and content types below are pi-web's display shape, the
// one the page renders after normalizeToolCalls() converts a raw message: tool calls by
// `toolCallId` / `toolName` / `input`; an image in pi's inline shape or a `source` pi-web built.
export type {
  BranchSummaryEntry,
  CompactionEntry,
  ContextEditEntry,
  CustomEntry,
  CustomMessageEntry,
  FileEntry,
  ModelChangeEntry,
  SessionEntry,
  SessionEntryBase,
  SessionHeader,
  SessionInfoEntry,
  SessionMessageEntry,
  ThinkingLevelChangeEntry,
} from "@earendil-works/pi-coding-agent";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** pi's package root does not export these two entry types; the union holds them. */
export type LabelEntry = Extract<SessionEntry, { type: "label" }>;
export type UsageEntry = Extract<SessionEntry, { type: "usage" }>;

export interface TextContent {
  type: "text";
  text: string;
}

/** An image as pi stores it (pi-ai's `ImageContent`): inline base64 data and its MIME type. */
export interface InlineImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

/**
 * A user or tool image deferred to a URL in history, or the page's own copy of a sent prompt.
 */
export interface SourceImageContent {
  type: "image";
  source: {
    type: "base64" | "url";
    media_type?: string;
    data?: string;
    url?: string;
    /** A deferred upload's size in bytes, so it still matches the inline image of the prompt it was sent as. */
    uploadBytes?: number;
  };
}

export type ImageContent = InlineImageContent | SourceImageContent;

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  /** Historical content is a short preview; full reasoning is loaded on demand. */
  deferred?: boolean;
}

export interface ToolCallContent {
  type: "toolCall";
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  /** Client-only buffer for streamed tool input. Never persisted to session files. */
  rawInput?: string;
}

export type AssistantContentBlock = TextContent | ImageContent | ThinkingContent | ToolCallContent;

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp?: number;
}

export interface AgentUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantContentBlock[];
  model: string;
  provider: string;
  stopReason?: string;
  errorMessage?: string;
  /** When the request started. */
  timestamp?: number;
  /** From `timestamp` until the response ended, measured by pi (pi 1.1); absent for older messages. */
  durationMs?: number;
  usage?: AgentUsage;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName?: string;
  content: (TextContent | ImageContent)[];
  isError?: boolean;
  details?: unknown;
  timestamp?: number;
  /** How long the tool ran, measured by pi with a monotonic clock (pi 1.1); absent for older results. */
  durationMs?: number;
  usage?: AgentUsage;
}

export interface CustomMessage {
  role: "custom";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  display: boolean;
  details?: unknown;
  timestamp?: number;
}

export interface BashExecutionMessage {
  role: "bashExecution";
  command: string;
  output: string;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: boolean;
  fullOutputPath?: string;
  /** Why a truncated output could not be saved to a temp file (pi 1.6.1). */
  fullOutputError?: string;
  excludeFromContext?: boolean;
  timestamp?: number;
}

export type AgentMessage = UserMessage | AssistantMessage | ToolResultMessage | CustomMessage | BashExecutionMessage;

export type ExtensionUiRequest =
  | {
      type: "extension_ui_request";
      id: string;
      method: "select";
      title: string;
      options: string[];
      timeout?: number;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "confirm";
      title: string;
      message: string;
      timeout?: number;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "input";
      title: string;
      placeholder?: string;
      timeout?: number;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "editor";
      title: string;
      prefill?: string;
      timeout?: number;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "notify";
      message: string;
      notifyType?: "info" | "warning" | "error";
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setStatus";
      statusKey: string;
      statusText?: string;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setWidget";
      widgetKey: string;
      widgetLines?: string[];
      widgetPlacement?: "aboveEditor" | "belowEditor";
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "set_editor_text";
      text: string;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "custom";
      lines: string[];
      closed?: boolean;
      /**
       * pi-web's own: no run waits for this one, so messages go to the agent beside it. A command
       * opened it for itself, or it is an overlay that leaves the keys to the editor.
       */
      besideRun?: true;
      /**
       * pi-web's own: the extension asked for the whole terminal (an overlay `"100%"` wide and
       * `"100%"` tall at most), so the page gives the panel the whole chat area and reports its
       * rows as well as its columns (`extension_ui_resize`).
       */
      fullscreen?: true;
      /**
       * pi-web's own: a web card answers this request (ADR 0008), and `lines` are its fallback.
       * A tool call's card, or the card a command's `custom()` named: its placement and the
       * JSON its `props()` returned at this render.
       */
      webCard?: WebCardOnRequest;
    };

/** A call another tool made while it ran (`ctx.executeTool()`, a codemode script's). */
export type NestedToolCall = { name: string; args: unknown };

export type WebCardOnRequest =
  /** `nestedTool`: the call has no tool card of its own in the page, so what it is comes along. */
  | { toolCallId: string; nestedTool?: NestedToolCall }
  | { placement: "float" | "panel"; props?: unknown };

/** The open request a tool call's web card answers. */
export type WebCardWait = { requestId: string; nestedTool?: NestedToolCall };

export type BlockingExtensionUiRequest = Extract<
  ExtensionUiRequest,
  { method: "select" | "confirm" | "input" | "editor" | "custom" }
>;

export type ExtensionUiResponse =
  | { type: "extension_ui_response"; id: string; value: string }
  | { type: "extension_ui_response"; id: string; confirmed: boolean }
  | { type: "extension_ui_response"; id: string; cancelled: true };

export interface ExtensionStatusItem {
  key: string;
  text: string;
}

export interface ExtensionWidgetItem {
  key: string;
  lines: string[];
  placement: "aboveEditor" | "belowEditor";
}

export interface BranchPreview {
  role?: "user" | "assistant";
  text: string;
}

export type SubagentSessionStatus =
  | "starting"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "aborted"
  | "interrupted";

export interface SessionTreeNode {
  entry: SessionEntry;
  children: SessionTreeNode[];
  label?: string;
  compressedEntryIds?: string[];
  /** A summary tree's count of folded entries, when `compressedEntryIds` keeps only those a reader needs. */
  compressedCount?: number;
  branchPreview?: BranchPreview;
}

export interface SessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  /** True while the sidebar has only header/stat metadata for this session. */
  detailsPending?: boolean;
  parentSessionId?: string; // source session for a fork, or parent session for a subagent or side chat
  /** How this session relates to another session. Forks remain top-level in the
   *  UI; subagent and side relations form a visible parent/child tree. */
  relation?:
    | { kind: "fork"; originSessionId?: string }
    | {
        kind: "subagent";
        parentSessionId: string;
        profile: string;
        description: string;
        status: SubagentSessionStatus;
      }
    | { kind: "side"; parentSessionId: string };
  /** Main repo root shared by all worktrees of this cwd (cwd itself for non-git dirs).
   *  Always set by the server; optional because the client builds transient
   *  SessionInfo objects before the first refresh. Fall back to cwd. */
  projectRoot?: string;
  /** Stable server-computed project identity for grouping and comparison.
   *  Unlike projectRoot, Windows keys are case- and separator-insensitive.
   *  Internal only: use projectRoot/cwd for display and filesystem operations. */
  projectKey?: string;
  /** Current git branch for any git repo (undefined for non-git or detached HEAD) */
  branch?: string;
  /** True when cwd is a linked git worktree (not the main checkout) */
  isWorktree?: boolean;
  /** True while the runtime session exists only in memory and its JSONL file
   *  has not been created yet. Disk-backed actions must wait until this clears. */
  transient?: boolean;
}

export interface SessionContext {
  messages: AgentMessage[];
  entryIds: string[]; // parallel to messages — the session entry id for each message
  oldestEntryId: string | null;
  hasMore: boolean;
  /** Turns on the branch before `oldestEntryId`, not loaded (the minimap numbers from it). */
  turnsBefore: number;
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
}
