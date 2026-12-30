import type {
  AgentSessionEvent,
  BashOperations,
  SessionManager,
  SettingsManager,
  SlashCommandInfo,
  Theme,
} from "@earendil-works/pi-coding-agent";
import type { AgentMessage as PiAgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

export interface BashResultLike {
  output: string;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: boolean;
  fullOutputPath?: string;
  fullOutputError?: string;
}

export interface ContextUsage {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

export interface ModelLike {
  id: string;
  provider: string;
  /** Dollars per million tokens. */
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextWindow?: number;
}

export interface ToolInfo {
  name: string;
  description: string;
  parameters?: unknown;
  promptGuidelines?: string[];
  /** How the model reaches the tool (pi >= 0.99); absent means `direct`. */
  exposure?: "direct" | "model-only" | "codemode" | "deferred" | "hidden";
  sourceInfo?: unknown;
}

/** pi's `navigateTree()` options: a branch summary's prompt and the label it is filed under. */
export interface NavigateTreeOptions {
  summarize?: boolean;
  customInstructions?: string;
  replaceInstructions?: boolean;
  label?: string;
}

export interface NavigateTreeResult {
  editorText?: string;
  cancelled: boolean;
  aborted?: boolean;
}

export interface SessionStatsInfo {
  sessionFile?: string;
  sessionId: string;
  sessionName?: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: ContextUsage;
  /** Estimated active time across all entries in the session file. */
  totalActiveMs?: number;
}

interface PromptTemplateLike {
  name: string;
  description?: string;
  sourceInfo: SlashCommandInfo["sourceInfo"];
}

interface SkillLike {
  name: string;
  description?: string;
  sourceInfo: SlashCommandInfo["sourceInfo"];
}

interface ResourceLoaderLike {
  getSkills(): { skills: SkillLike[] };
  getExtensions?(): {
    extensions?: readonly { path: string }[];
    errors?: readonly { path: string; error: string }[];
    warnings?: readonly { path: string; warning: string }[];
  };
  getAgentsFiles(): { agentsFiles: Array<{ path: string; content: string }> };
}

interface ExtensionRunnerLike {
  getCommand(name: string): {
    getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string; description?: string }> | null | Promise<Array<{ value: string; label: string; description?: string }> | null>;
  } | undefined;
  getRegisteredCommands(): Array<{
    invocationName: string;
    description?: string;
    sourceInfo: SlashCommandInfo["sourceInfo"];
  }>;
  emit?(event:
    | { type: "session_shutdown"; reason: "quit" }
    | { type: "session_before_fork"; entryId: string; position: "before" | "at" }
    | { type: "session_before_switch"; reason: "new" | "resume"; targetSessionFile?: string }
  ): Promise<unknown>;
  hasHandlers?(eventType: string): boolean;
  /** pi's `user_bash` hook: an extension may run a `!` command itself (`result`) or say how (`operations`). */
  emitUserBash?(event: { type: "user_bash"; command: string; excludeFromContext: boolean; cwd: string }): Promise<
    { operations: BashOperations; result?: never } | { operations?: never; result: BashResultLike } | undefined
  >;
  setUIContext?(uiContext?: unknown, mode?: "tui" | "rpc" | "json" | "print"): void;
}

type DialogOptionsLike = {
  signal?: AbortSignal;
  timeout?: number;
};

type WidgetOptionsLike = {
  placement?: "aboveEditor" | "belowEditor";
};

export interface ExtensionUiContextLike {
  select(title: string, options: string[], opts?: DialogOptionsLike): Promise<string | undefined>;
  confirm(title: string, message: string, opts?: DialogOptionsLike): Promise<boolean>;
  input(title: string, placeholder?: string, opts?: DialogOptionsLike): Promise<string | undefined>;
  editor(title: string, prefill?: string, opts?: DialogOptionsLike): Promise<string | undefined>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
  onTerminalInput(): () => void;
  setStatus(key: string, text: string | undefined): void;
  setWorkingMessage(message?: string): void;
  setWorkingVisible(visible: boolean): void;
  setWorkingIndicator(options?: { frames?: string[]; intervalMs?: number }): void;
  setHiddenThinkingLabel(label?: string): void;
  setWidget(key: string, content: string[] | ((...args: never[]) => unknown) | undefined, options?: WidgetOptionsLike): void;
  setFooter(factory: unknown): void;
  setHeader(factory: unknown): void;
  setTitle(title: string): void;
  custom<T = unknown>(...args: unknown[]): Promise<T>;
  pasteToEditor(text: string): void;
  setEditorText(text: string): void;
  getEditorText(): string;
  addAutocompleteProvider(): void;
  setEditorComponent(): void;
  getEditorComponent(): undefined;
  readonly theme: Theme;
  getAllThemes(): unknown[];
  getTheme(name: string): undefined;
  setTheme(theme: unknown): { success: boolean; error?: string };
  getToolsExpanded(): boolean;
  setToolsExpanded(expanded: boolean): void;
}

export interface AgentSessionLike {
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  readonly autoCompactionEnabled: boolean;
  readonly autoRetryEnabled: boolean;
  readonly model: ModelLike | undefined;
  /** Under a virtual selection, the physical model of the latest response: its limits apply. */
  readonly routedModel?: { model: ModelLike };
  readonly modelRuntime: {
    getModel: (provider: string, modelId: string) => ModelLike | undefined;
    refresh: (options?: { allowNetwork?: boolean; providers?: string[]; signal?: AbortSignal }) => Promise<unknown>;
    getAvailableSnapshot?: () => readonly { provider: string }[];
  };
  readonly scopedModels?: readonly { model: { provider: string } }[];
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  /**
   * The prompt this session would send right now, rendered from its current options.
   *
   * Readable before the first run, unlike `agent.state.systemPrompt`, which replays the
   * transcript and is empty until a run persists a system message. It does not keep the
   * sections a `before_agent_start` handler changed for a finished run; the replay does.
   */
  readonly systemPrompt: string;
  readonly agent: {
    readonly toolExecution: "parallel" | "sequential";
    state?: {
      /** Replayed from the transcript's system messages since Pi 0.86; never assign it. */
      readonly systemPrompt?: string;
      thinkingLevel?: string;
      streamingMessage?: PiAgentMessage;
      /** The declared tools, with the descriptions `prepareLoadout` hooks set for the model. */
      readonly tools?: readonly { readonly name: string; readonly description: string; readonly executionMode?: "parallel" | "sequential" }[];
    };
    /** How many queued steers a turn takes; the SDK reads it from settings at creation and reload. */
    steeringMode?: "all" | "one-at-a-time";
    /** How many queued follow-ups a turn takes, read like `steeringMode`. */
    followUpMode?: "all" | "one-at-a-time";
    /** Steers and follow-ups pi has queued, its custom messages included (`getSteeringMessages()` lists texts only). */
    hasQueuedMessages(): boolean;
    /** The current run's abort signal; Stop aborts it. */
    readonly signal?: AbortSignal;
  };
  readonly extensionRunner: ExtensionRunnerLike;
  readonly promptTemplates: readonly PromptTemplateLike[];
  readonly resourceLoader: ResourceLoaderLike;

  readonly bindExtensions?: unknown;
  dispose(): void;
  reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void>;
  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
  prompt(text: string, options?: {
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    streamingBehavior?: "steer" | "followUp";
    source?: "interactive" | "rpc";
    /** Called once the SDK accepts the input; a rejected prompt only rejects the returned promise. */
    preflightResult?: (disposition: "handled" | "queued" | "started") => void;
  }): Promise<void>;
  sendCustomMessage<T = unknown>(message: {
    customType: string;
    content: string | (TextContent | ImageContent)[];
    display: boolean;
    details?: T;
  }, options?: {
    triggerTurn?: boolean;
    deliverAs?: "steer" | "followUp" | "nextTurn";
  }): Promise<void>;
  abort(): Promise<void>;
  waitForIdle(): Promise<void>;
  executeBash(command: string, onChunk?: (chunk: string) => void, options?: {
    excludeFromContext?: boolean;
    operations?: BashOperations;
  }): Promise<BashResultLike>;
  /** Writes a `!` command's result to the session, as executeBash does; for a result an extension produced. */
  recordBashResult?(command: string, result: BashResultLike, options?: { excludeFromContext?: boolean }): void;
  abortBash(): void;
  readonly isBashRunning: boolean;
  /** Whether a `!` command's result is still held until the active run settles; optional on test sessions. */
  readonly hasPendingBashMessages?: boolean;
  /** An auto-retry waiting out its backoff; optional because test sessions leave it out. */
  readonly isRetrying?: boolean;
  setModel(model: ModelLike): Promise<void>;
  navigateTree(targetId: string, options?: NavigateTreeOptions): Promise<NavigateTreeResult>;
  setThinkingLevel(level: string): void;
  compact(customInstructions?: string): Promise<unknown>;
  setSessionName(name: string): void;
  getSessionStats(): Omit<SessionStatsInfo, "sessionName">;
  getLastAssistantText(): string | undefined;
  setAutoCompactionEnabled(enabled: boolean): void;
  setAutoRetryEnabled(enabled: boolean): void;
  steer(text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): Promise<"handled" | "queued">;
  followUp(text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): Promise<"handled" | "queued">;
  readonly pendingMessageCount: number;
  getSteeringMessages(): readonly string[];
  getFollowUpMessages(): readonly string[];
  clearQueue(): { steering: string[]; followUp: string[] };
  getAllTools(): ToolInfo[];
  getActiveToolNames(): string[];
  setActiveToolsByName(names: string[]): void;
  abortCompaction(): void;
  getContextUsage(): ContextUsage | undefined;
  /** Rebuilds the agent's messages from the session file; after a `ctx.newSession()` setup wrote to it. */
  refreshContext?(): void;
}
