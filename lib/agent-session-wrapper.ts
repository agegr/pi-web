import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { PiWebAgentEvent, ServerAgentEvent } from "./agent-events";
import { getAgentDir, SessionManager, type AgentSessionEvent, type ModelRuntime, type SettingsManager } from "@earendil-works/pi-coding-agent";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "crypto";
import { existsSync, statSync } from "fs";
import { dirname } from "path";
import { isDeepStrictEqual } from "util";
import { validateAgentImages } from "./image-attachments";
import { EXTENSION_REPORTED_CODE } from "./agent-client";
import { cwdMissingError } from "./missing-cwd";
import { refusal } from "./errors";
import { writeUnflushedSession } from "./session-file-write";
import { invalidateModelsCache } from "./models-cache";
import { invalidateModelRuntimeWithExtensions } from "./model-runtime";
import { findDeferredModel } from "./deferred-provider-models";
import { isBlockingExtensionUiRequest } from "./extension-ui-queue";
import { liveOutputPreview } from "./message-display";
import { createProjectCommandBashOperations } from "./project-command-env";
import {
  cacheSessionPath,
  getLatestModelChange,
  invalidateSessionListCache,
  invalidateSessionManagerCache,
  invalidateSessionPathCache,
  openSessionManager,
  readLatestSessionEntryId,
  resolveListedSessionByPath,
  resolveSessionPath,
} from "./session-reader";
import { expandSessionReferences, resolveSessionReferenceForSend } from "./session-reference";
import { computeLiveSessionTotalActiveMs } from "./session-timing";
import { memoBySessionState } from "./session-entry-fold";
import { getProjectTrustStatus } from "./project-trust";
import { hasActiveSessionLivenessProvider } from "./session-liveness";
import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import type { AgentSessionLike, ExtensionUiContextLike, NavigateTreeOptions, ToolInfo } from "./pi-types";
import type { BlockingExtensionUiRequest, ExtensionUiRequest, ExtensionUiResponse, NestedToolCall, SessionMessageEntry } from "./types";
import { WebPluginHost } from "./web-plugins";
import { readSubagentSessionResources, SUBAGENT_CONTROL_TOOL_NAMES } from "./subagents";
import type { SubagentActiveTool } from "./subagent-progress";
import { hasSideMetadata } from "./side-session";
import { SIDE_SESSION_NAME, sideChatNameFrom } from "./session-family";
import { getLiveSubagentStatus, hasUnsettledSubagentRun } from "./subagent-runtime";
import { resolveShellTools } from "./powershell-settings";
import type { McpHost } from "./mcp-host";
import type { DebugMcpHost, DebugWrapperSnapshot } from "./debug-types";
import { mcpPromptPreparation, type McpCommandCandidate } from "./mcp-command";
import { isNestedToolExecutionEvent, liveToolExecutionEvent, parallelToolCallIds } from "./agent-event-wire";
import { anthropicExtraUsageIssue } from "./anthropic-extra-usage";
import { collectStartupIssues, extensionErrorMessage, limitStartupNotices, type StartupIssue } from "./startup-issues";
import { collectLiveSessionNotices, readNoticeSettings, shownNotices } from "./transcript-notices-server";
import { readSessionToolSelection } from "./session-tool-selection";
import { isThinkingLevel } from "./thinking-levels";
import type { CustomUiInput } from "./custom-ui-input";
import { ExtensionUiHost } from "./extension-ui-host";
import { recordSessionClosed } from "./rpc-session-lifecycle";
import { isRecord } from "./is-record";
import { runNotice } from "./notification-reply";

// AgentSessionWrapper: one pi AgentSession as pi-web runs it (commands, events,
// extension UI, idle shutdown). lib/rpc-manager.ts keeps the registry of live
// wrappers and starts them (`startRpcSession()`); its public names are re-exported
// there, so importers keep using rpc-manager.

// ============================================================================
// Types
// ============================================================================

/** One event of a session, as its listeners receive it (`lib/agent-events.ts`). */
export type AgentEvent = ServerAgentEvent;

type EventListener = (event: AgentEvent) => void;

type SdkEvent<T extends AgentSessionEvent["type"]> = Extract<AgentSessionEvent, { type: T }>;

/**
 * A prompt parked while a manual compaction runs. pi's SDK refuses prompts then
 * ("Cannot submit a prompt while compaction is in progress"), so the wrapper
 * holds the submission and flushes it FIFO at compaction end, as pi's TUI
 * `compactionQueuedMessages` does (interactive-mode.js).
 */
type ParkedPrompt = {
  message: string;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
  /** The composer's steer / followUp; undefined: sent as a fresh prompt, parked as steer (the TUI's Enter). */
  streamingBehavior?: "steer" | "followUp";
  /** Settles the admission's `pendingPromptCount` (idempotent): on delivery, recall, Stop or a failed send. */
  settle: () => void;
  /** A flush is waiting for its admission; it stays a queue row (Recall, Stop) until then. */
  delivering?: boolean;
};

/** What Recall and Stop hand back to the composer: the texts by queue, and the queued and parked prompts' images. */
type RecalledPrompts = {
  steering: string[];
  followUp: string[];
  images?: Array<{ data: string; mimeType: string }>;
};
/**
 * `sessionName`: the live session's own title (its newest `session_info`), read without a disk scan.
 * `failed`: the run ended on an error; `reply`: how its answer begins (`runNotice()`).
 */
type AgentRunCompleteListener = (sessionId: string, sessionName: string | undefined, failed: boolean, reply?: string) => void;
/** `message`: what the dialog asks, as pi's program status reports it; empty when it names nothing. */
type AwaitingInputListener = (sessionId: string, sessionName: string | undefined, requestId: string, message: string) => void;

/** A run's dialog unanswered this long is pushed: someone at the page answers sooner. */
const AWAITING_INPUT_PUSH_DELAY_MS = 20_000;

/**
 * The extension command whose handler is running, set around pi's `prompt()` for a command.
 * A card its `custom()` claims is read from that command's extension folder, and one placed
 * in the panel calls `release`: the prompt is handed back, so the session is idle beside the
 * card, as pi's TUI reports it, instead of running until the UI closes.
 */
type CommandPromptScope = {
  wrapper: AgentSessionWrapper;
  command: McpCommandCandidate;
  release: () => void;
  /** The command was typed while an agent run was going: its own dialogs are not that run's. */
  duringRun: boolean;
};
const commandPromptScope = new AsyncLocalStorage<CommandPromptScope>();

/** What `ctx.newSession()` takes, as pi's `ExtensionCommandContext` declares it. */
type NewSessionOptionsLike = {
  parentSession?: string;
  setup?: (sessionManager: SessionManager) => Promise<void>;
  withSession?: (ctx: unknown) => Promise<void>;
};

/** What `ctx.fork()` takes after the entry id. */
type ForkOptionsLike = {
  position?: "before" | "at";
  withSession?: (ctx: unknown) => Promise<void>;
};

/** What `ctx.switchSession()` takes after the session file path. */
type SwitchSessionOptionsLike = {
  withSession?: (ctx: unknown) => Promise<void>;
};

/** Starts a replacement session as the registry starts any (`startRpcSession()` in lib/rpc-manager.ts). */
type StartNewSession = (sessionId: string, sessionFile: string, options: RpcSessionStartOptions) => Promise<AgentSessionWrapper>;

/** A user message's text, as pi's runtime hands it to the editor after a fork. */
function userMessageText(content: string | readonly { type: string; text?: string }[]): string {
  if (typeof content === "string") return content;
  return content.map((block) => block.type === "text" ? block.text ?? "" : "").join("");
}

/** How often a replaced source looks whether the command that replaced it has ended. */
const REPLACED_SOURCE_POLL_MS = 50;

type ExtensionCommandContextActionsLike = {
  waitForIdle: () => Promise<void>;
  newSession: (options?: NewSessionOptionsLike) => Promise<{ cancelled: boolean }>;
  fork: (entryId: string, options?: ForkOptionsLike) => Promise<{ cancelled: boolean }>;
  navigateTree: (targetId: string, options?: NavigateTreeOptions) => Promise<{ cancelled: boolean }>;
  switchSession: (sessionPath: string, options?: SwitchSessionOptionsLike) => Promise<{ cancelled: boolean }>;
  reload: () => Promise<void>;
};

// `debugSnapshot` is optional: a host built before a hot reload lacks it.
type WrapperMcpHost = Pick<McpHost, "prepareForPrompt" | "dispose"> & Partial<Pick<McpHost, "debugSnapshot">>;

type AgentSessionWrapperOptions = {
  /**
   * The web plugin host on this session's event bus (ADR 0008, lib/web-plugins.ts). Absent
   * (a subagent the controller registers), the session has no cards and claims go unheard.
   */
  webPlugins?: WebPluginHost;
  /** A normal session: its cards are what its folder's sessions read without a runtime draw with. */
  rememberWebCards?: boolean;
  exactSystemPrompt?: () => string;
  chatOnly?: boolean;
  onAgentRunComplete?: AgentRunCompleteListener;
  /** A run parked on a dialog that nobody answered within the delay, once per request. */
  onAwaitingInput?: AwaitingInputListener;
  awaitingInputPushDelayMs?: number;
  suppressCompletionNotifications?: boolean;
  /** A subagent's wrapper: a run ended and nothing is left to do. */
  onDirectTurnSettled?: (aborted: boolean) => void;
  /** Connects the session's MCP servers before a prompt starts a run, and lets go of them when it closes (lib/mcp-host.ts). */
  mcpHost?: WrapperMcpHost;
  /** Chat only: the extension-provided model the session wanted, named when a prompt finds no model. */
  chatOnlyExtensionModel?: { provider: string; id: string };
  sideChat?: boolean;
  /**
   * The notices of what went wrong as the session started (lib/startup-issues.ts), told to every
   * stream it opens. Left out (a subagent, a side chat), the wrapper keeps none: its parent's page said them.
   */
  startupIssues?: readonly StartupIssue[];
  /**
   * Runs once session_start has run, as the last step of the first binding: what waits for the
   * binding (prompts, get_commands, get_state) sees what it did. Handles its own errors.
   */
  afterSessionStart?: () => Promise<void>;
  /** The deferred model (#1240) and level afterSessionStart switches to; see pendingStartupModel(). */
  deferredStartupModel?: StartupModelTarget;
  /**
   * Starts the session an extension command's `ctx.newSession()` opens. Absent (a subagent, a
   * side chat, a test wrapper), `ctx.newSession()` is cancelled, as before pi-web supported it.
   */
  startNewSession?: StartNewSession;
};

type StartupModelTarget = { provider: string; id: string; thinkingLevel?: string };

/** Startup notices kept for later streams: the loader's (capped), the model, then session_start errors. */
const STARTUP_NOTICE_LIMIT = 20;

/**
 * Chat only loads no extensions, so a provider one registers is missing from its runtime (#804).
 * Said instead of "Model not found", or pi's "No API key found" for a session left without a model.
 */
export function chatOnlyExtensionModelError(provider: string, modelId: string): Error {
  return refusal(
    `${provider}/${modelId} is provided by an extension, and Chat only loads no extensions. Choose another model or tool preset.`,
    409,
  );
}

export const MCP_WAIT_STOPPED_MESSAGE = "Stopped while MCP servers were connecting; the message was not sent.";

/** A running `!` command's output tail kept for the page (UTF-16 units), and how often its last lines go out (createBashOutputSnapshots). */
const BASH_OUTPUT_TAIL_CHARS = 16 * 1024;
const BASH_OUTPUT_INTERVAL_MS = 150;

const IDLE_RESET_EVENT_TYPES = new Set([
  "agent_end",
  "agent_settled",
  "compaction_end",
]);

const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Resolves the PI_WEB_IDLE_TIMEOUT_MS environment variable into a session idle
 * timeout in milliseconds. An unset/blank value returns the 10-minute default,
 * `0` disables idle shutdown, and positive values up to Node's timer limit
 * (2147483647 ms) are used as-is. Invalid or out-of-range values fall back to
 * the default with a console warning.
 * @param rawValue Value to parse; defaults to the environment variable.
 */
export function resolveSessionIdleTimeoutMs(
  rawValue: string | undefined = process.env.PI_WEB_IDLE_TIMEOUT_MS,
): number {
  if (rawValue !== undefined && rawValue.trim() !== "") {
    const parsed = Number(rawValue);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 2_147_483_647) return parsed;
    console.warn(`[pi-web] invalid PI_WEB_IDLE_TIMEOUT_MS "${rawValue}", falling back to 10 minutes`);
  }
  return DEFAULT_SESSION_IDLE_TIMEOUT_MS;
}

/** Resolved once: the debug panel reads it rather than resolving the variable again, which warns. */
export const SESSION_IDLE_TIMEOUT_MS = resolveSessionIdleTimeoutMs();

const DEFAULT_SESSION_SHUTDOWN_DEADLINE_MS = 5_000;

/**
 * Resolves the PI_WEB_SHUTDOWN_DEADLINE_MS environment variable into the time
 * extensions get to handle `session_shutdown` before the wrapper disposes the
 * SDK session anyway. An unset/blank value returns the 5-second default, and
 * positive values up to Node's timer limit (2147483647 ms) are used as-is.
 * `0`, invalid and out-of-range values fall back to the default with a console
 * warning: shutdown always has a deadline.
 * @param rawValue Value to parse; defaults to the environment variable.
 */
export function resolveSessionShutdownDeadlineMs(
  rawValue: string | undefined = process.env.PI_WEB_SHUTDOWN_DEADLINE_MS,
): number {
  if (rawValue !== undefined && rawValue.trim() !== "") {
    const parsed = Number(rawValue);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 2_147_483_647) return parsed;
    console.warn(`[pi-web] invalid PI_WEB_SHUTDOWN_DEADLINE_MS "${rawValue}", falling back to 5 seconds`);
  }
  return DEFAULT_SESSION_SHUTDOWN_DEADLINE_MS;
}

export const SESSION_SHUTDOWN_DEADLINE_MS = resolveSessionShutdownDeadlineMs();

/** Bounds `set_model`'s offline provider refresh, as pi's model selector bounds its own. */
const MODEL_REFRESH_TIMEOUT_MS = 15_000;

// pi writes a session file at the first user message, so a session with no
// conversation on disk has nothing to copy from yet.
const UNSAVED_SESSION_FORK_ERROR =
  "This session has not been saved yet. Send a message before forking it.";

/** What `send()` checks of a command before it runs it. A command not listed has none of these. */
type CommandRule = {
  /**
   * Reads, or answers the page: allowed while a fork or clone copies the session, and not
   * counted among the session commands that a copy waits out.
   */
  readOnly?: true;
  /** Waits until the extensions are bound: their commands, completions and input hooks. */
  waitsForExtensions?: true;
  /** Carries images for the model, checked before anything else. */
  carriesImages?: true;
  /** Copies the session: refused while another session command runs. */
  copiesSession?: true;
};

const COMMAND_RULES: Readonly<Record<string, CommandRule>> = {
  prompt: { waitsForExtensions: true, carriesImages: true },
  steer: { waitsForExtensions: true, carriesImages: true },
  follow_up: { waitsForExtensions: true, carriesImages: true },
  get_commands: { readOnly: true, waitsForExtensions: true },
  get_argument_completions: { readOnly: true, waitsForExtensions: true },
  get_state: { readOnly: true },
  get_session_stats: { readOnly: true },
  get_last_assistant_text: { readOnly: true },
  get_tools: { readOnly: true },
  extension_ui_response: { readOnly: true },
  extension_ui_input: { readOnly: true },
  extension_ui_resize: { readOnly: true },
  extension_footer_resize: { readOnly: true },
  dismiss_editor_suggestion: { readOnly: true },
  custom_ui_result: { readOnly: true },
  custom_ui_message: { readOnly: true },
  custom_ui_inputs: { readOnly: true },
  fork: { copiesSession: true },
  clone: { copiesSession: true },
};

function commandRule(type: string): CommandRule {
  return Object.hasOwn(COMMAND_RULES, type) ? COMMAND_RULES[type] : {};
}

/**
 * True for a command that only reads or answers the page: it appends nothing to the session
 * file and branches from nothing, so it cannot leave another process's entries behind.
 */
export function isReadOnlyCommand(type: string): boolean {
  return commandRule(type).readOnly === true;
}

export interface RpcSessionStartOptions {
  toolNames?: string[];
  initialModel?: { provider: string; modelId: string };
  allowInitialModelFallback?: boolean;
  thinkingLevel?: ThinkingLevel;
  /**
   * A subagent child's parent's model runtime, which the child runs on as at spawn. Without it,
   * a child whose parent is open takes the parent's from the registry.
   */
  parentModelRuntime?: ModelRuntime;
}

export const CODING_TOOL_NAMES = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];
// The SDK's DEFAULT_THINKING_LEVEL (dist/core/defaults.js), which it does not export.
export const SDK_DEFAULT_THINKING_LEVEL: ThinkingLevel = "medium";


// `ctx.mode` for extensions. pi's docs tell authors to guard `custom()` with
// `ctx.mode === "tui"`, and pi's RPC mode answers `custom()` with nothing; this
// page renders it, so extensions are told they run in the TUI.
const EXTENSION_MODE = "tui" as const;

// Tools that belong to the session, not to a branch of it: the ones that reach other tools,
// and pi-web's subagent tools, which the built-in subagent setting switches on for the whole
// session. Navigation keeps them although the target branch was recorded without them.
const SESSION_TOOL_NAMES = new Set<string>(["codemode", "tool_search", ...SUBAGENT_CONTROL_TOOL_NAMES]);

/**
 * The active tools for a coding tool selection. The selection replaces only the coding
 * tools: every other tool named in `carry` that is still registered and not withdrawn stays
 * active, so a tool an extension, `tool_search`, or `defaultTools` activated survives, and a
 * tool one switched off stays off. Nothing else is added: pi itself activates the extension
 * tools it registers (all of them when it builds or reloads a session, then each new one), so
 * `carry` already holds them. An empty selection is Chat only.
 *
 * Order follows `carry`, the order the `pi` CLI declares for the same set: regrouping the
 * coding tools ahead rewrites the prompt's `<tools>` section and drops the provider's prompt
 * cache on every harness switch (#1405). Newly selected coding tools go at the end.
 */
export function resolveActiveToolNames(
  session: AgentSessionLike,
  requested: readonly string[],
  carry: readonly string[],
): string[] {
  if (requested.length === 0) return [];

  const codingToolNames = new Set(CODING_TOOL_NAMES);
  const registered = new Map(session.getAllTools().map((tool) => [tool.name, tool]));
  const selectedToolNames = resolveShellTools(
    requested.filter((name) => codingToolNames.has(name)),
    session.settingsManager.getDefaultTools(),
  );
  const carriedToolNames = carry.filter((name) => {
    if (codingToolNames.has(name)) return selectedToolNames.includes(name);
    const tool = registered.get(name);
    return tool !== undefined && tool.exposure !== "hidden";
  });

  return [...new Set([...carriedToolNames, ...selectedToolNames])];
}

/** pi's "Cannot submit a prompt while compaction is in progress" rejection. */
function isCompactionInProgressError(error: unknown): boolean {
  return error instanceof Error && /compaction is in progress/i.test(error.message);
}

// ============================================================================
// AgentSessionWrapper
// Wraps AgentSession with the same interface the rest of the app expects
// ============================================================================

/** A running top-level tool call's start, when this process saw it, and its latest update. */
interface ActiveToolEvents {
  start: SdkEvent<"tool_execution_start">;
  startedAt: number;
  update?: SdkEvent<"tool_execution_update">;
}

const contextUsageBySession = new WeakMap<object, { key: readonly unknown[]; value: ReturnType<AgentSessionLike["getContextUsage"]> }>();

export class AgentSessionWrapper {
  // A Set, not an array: an SSE stream unsubscribes from inside emit() when it
  // closes on session_shutdown, and splicing an array mid-iteration made the
  // next stream miss that same event.
  private listeners = new Set<EventListener>();
  private activeToolEvents = new Map<string, ActiveToolEvents>();
  /** The running calls another tool made (`ctx.executeTool()`), for a web card's claim (ADR 0008). */
  private nestedToolCalls = new Map<string, NestedToolCall>();
  private completedToolEvents = new Map<string, SdkEvent<"tool_execution_end">>();
  private pendingParallelToolCalls = new Set<string>();
  /** Where this wrapper's `!` commands spilled their output: pi holds one run beside a run until the run settles, while its card already links the file. */
  private readonly bashOutputPaths = new Set<string>();
  /** Extension dialogs, custom UIs, widgets, statuses and web cards (`lib/extension-ui-host.ts`). */
  readonly ui: ExtensionUiHost;
  private pendingPromptCount = 0;
  /** Prompts that reached send() and wait on the extensions or their admission, not counted yet. */
  private arrivingPromptCount = 0;
  // Prompts waiting for the running compaction to finish (ParkedPrompt above).
  private parkedDuringCompaction: ParkedPrompt[] = [];
  private activeMutatingCommands = 0;
  private sessionReplacement: "fork" | "clone" | "new" | null = null;
  /** True while an extension's `ctx.switchSession()` is opening another session; leaves this session alive. */
  private switchingSession = false;
  /** The session an extension command's ctx.newSession() opened for this one; told to every stream that opens after. */
  private replacedBy: string | null = null;
  private agentRunNeedsCompletion = false;
  // Whether the last run ended because it was stopped (pi 1.1's `agent_settled.aborted`), not finished.
  private lastRunAborted = false;
  // The last run's last reply: whether it is an error is whether the run failed, as pi's program
  // status reports it, so a reply a retry replaced does not count.
  private lastRunReply: AgentMessage | null = null;
  private readonly manualCompactionWork = new Set<Promise<void>>();
  private readonly compactWithoutContinuation: AgentSessionLike["compact"] | undefined;
  private promptAdmissionTail: Promise<void> = Promise.resolve();
  private extensionsBound = false;
  private extensionBindingPromise: Promise<void> | null = null;
  private extensionBindingError: unknown = null;
  // get_state calls waiting for the binding, released early by a blocking dialog (waitForStateRead()).
  private blockingUiWaiters = new Set<() => void>();
  private readonly exactSystemPrompt?: () => string;
  private readonly chatOnly: boolean;
  private readonly onAgentRunComplete?: AgentRunCompleteListener;
  private readonly onAwaitingInput?: AwaitingInputListener;
  private readonly awaitingInputPushDelayMs: number;
  // One entry per request already scheduled, kept after its timer fired (null) while the request
  // is open: a custom UI re-sends its request on every render, and must not push again.
  private readonly awaitingInputPushes = new Map<string, ReturnType<typeof setTimeout> | null>();
  private readonly onDirectTurnSettled?: (aborted: boolean) => void;
  private readonly suppressCompletionNotifications: boolean;
  private readonly mcpHost?: WrapperMcpHost;
  private readonly chatOnlyExtensionModel?: { provider: string; id: string };
  private readonly sideChat: boolean;
  private readonly startNewSession?: StartNewSession;
  private readonly afterSessionStart?: () => Promise<void>;
  private deferredStartupModel: StartupModelTarget | null;
  // What the session was built on, so a model or level picked before the deferred switch stands.
  private readonly builtOnModel: string | undefined;
  private readonly builtOnThinkingLevel: string | undefined;
  private mcpHostDisposed = false;
  // The MCP wait of the prompt being admitted; Stop ends it.
  private mcpPromptWait: { controller: AbortController; done: Promise<void> } | null = null;
  private unsubscribe: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private onDestroyCallback: (() => void) | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private sessionShutdownEmitted = false;
  private extensionShutdownRequested = false;
  private extensionShutdownComplete = false;
  private forceShutdownOnIdle = false;
  /** Stop's forced shutdown waits out a `!` command too (`abort_bash`); a run's Stop, only the run. */
  private forceShutdownCoversShell = false;
  // What went wrong as the session started, told to each stream under the same ids (the page
  // shows each once); null on a subagent's or side chat's wrapper.
  private readonly startupNotices: ExtensionUiRequest[] | null;
  /** A `!` command waiting on its `user_bash` handlers, before pi counts it as running. */
  private userBashPending = false;
  // The armed idle timer is the forced cleanup Stop scheduled.
  private forcedIdleTimerArmed = false;
  private _alive = true;
  private resolveDisposed: () => void = () => {};
  private readonly disposed = new Promise<void>((resolve) => { this.resolveDisposed = resolve; });
  // Set when shutdown() starts. The SDK session stays usable until destroy(),
  // but lookups must treat the wrapper as gone from this point on.
  private closing = false;
  // Bookkeeping for the debug panel (getDebugSnapshot()): times and type names only, written
  // beside the code they describe and read nowhere else.
  private readonly createdAt = Date.now();
  private startedAt: number | null = null;
  private closingAt: number | null = null;
  // When the armed idle timer fires; idleTimer itself is never set back to null.
  private idleDeadlineAt: number | null = null;
  private idleLastResetAt: number | null = null;
  private lastEventType: string | null = null;
  private lastEventAt: number | null = null;
  private lastCommandType: string | null = null;
  private lastCommandAt: number | null = null;

  constructor(
    public readonly inner: AgentSessionLike,
    options: AgentSessionWrapperOptions = {},
  ) {
    this.exactSystemPrompt = options.exactSystemPrompt;
    this.chatOnly = options.chatOnly ?? false;
    this.ui = new ExtensionUiHost({
      sessionId: () => this.sessionId,
      cwd: () => this.cwd,
      availableProviderCount: () => {
        // pi's TUI counts the scoped models' providers, or every available one without a scope.
        const scoped = this.inner.scopedModels ?? [];
        const models = scoped.length > 0
          ? scoped.map((entry) => entry.model)
          : this.inner.modelRuntime.getAvailableSnapshot?.() ?? [];
        return new Set(models.map((model) => model.provider)).size;
      },
      emit: (event) => this.emitPiWeb(event),
      isWatched: () => this.listeners.size > 0,
      isAlive: () => this._alive,
      getAllTools: () => this.inner.getAllTools(),
      extensionPaths: () => (this.inner.resourceLoader?.getExtensions?.()?.extensions ?? []).map(({ path }) => path),
      toolNameOfCall: (toolCallId) => {
        const toolName = (this.activeToolEvents.get(toolCallId)?.start as { toolName?: unknown } | undefined)?.toolName;
        return typeof toolName === "string" ? toolName : undefined;
      },
      nestedToolCall: (toolCallId) => this.nestedToolCalls.get(toolCallId),
      commandScope: () => {
        const scope = commandPromptScope.getStore();
        return scope?.wrapper === this ? scope : undefined;
      },
      isCommandsOwnUi: () => this.isCommandsOwnUi(),
      webPlugins: options.webPlugins,
      rememberWebCards: options.rememberWebCards === true,
    });
    this.onAgentRunComplete = options.onAgentRunComplete;
    this.onAwaitingInput = options.onAwaitingInput;
    this.awaitingInputPushDelayMs = options.awaitingInputPushDelayMs ?? AWAITING_INPUT_PUSH_DELAY_MS;
    this.onDirectTurnSettled = options.onDirectTurnSettled;
    this.suppressCompletionNotifications = options.suppressCompletionNotifications ?? false;
    this.mcpHost = options.mcpHost;
    this.chatOnlyExtensionModel = options.chatOnlyExtensionModel;
    this.sideChat = options.sideChat === true;
    this.startNewSession = options.startNewSession;
    this.afterSessionStart = options.afterSessionStart;
    this.deferredStartupModel = options.deferredStartupModel ?? null;
    this.builtOnModel = inner.model && `${inner.model.provider}/${inner.model.id}`;
    this.builtOnThinkingLevel = inner.agent?.state?.thinkingLevel;
    this.startupNotices = options.startupIssues ? [] : null;
    for (const issue of options.startupIssues ?? []) this.notifyIssue(issue);

    // An extension's ctx.compact() calls the public SDK method, and its onComplete may
    // start the next turn. Observe the call itself: agent_settled and the interrupted
    // prompt can finish before compaction_start, so neither can tell us whether the
    // abort is terminal. The wrapper's own `compact` command has no completion callback
    // and keeps the untracked method: prompts parked meanwhile report their own prompt_done.
    const compact = inner.compact?.bind(inner);
    this.compactWithoutContinuation = compact;
    if (compact) inner.compact = (...args) => this.trackManualCompactionWork(compact(...args));
    const prompt = inner.prompt?.bind(inner);
    if (prompt) inner.prompt = (...args) => {
      // A completion callback can submit a prompt whose async input/auth preflight
      // has not set isStreaming yet. Follow that promise as well as active runs.
      const duringCompaction = this.manualCompactionWork.size > 0 && !inner.isCompacting;
      const operation = prompt(...args);
      return duringCompaction ? this.trackManualCompactionWork(operation) : operation;
    };
  }

  private trackManualCompactionWork<T>(operation: Promise<T>): Promise<T> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.manualCompactionWork.add(promise);
    const finish = () => {
      this.manualCompactionWork.delete(promise);
      resolve();
      this.notifyAgentRunCompleteIfIdle();
      this.checkExtensionShutdown();
    };
    // Attach after the caller: the SDK's await in ctx.compact() must get to run
    // onComplete (or onError) before we decide whether its session will continue.
    queueMicrotask(() => { void operation.then(finish, finish); });
    return operation;
  }

  waitForCompactionContinuation(): Promise<void> | undefined {
    if (this.manualCompactionWork.size === 0) return;
    return this.drainManualCompactionWork();
  }

  private async drainManualCompactionWork(): Promise<void> {
    for (;;) {
      if (this.manualCompactionWork.size > 0) {
        await Promise.all(this.manualCompactionWork);
      } else if (this.inner.isStreaming) {
        // sendCustomMessage({ triggerTurn: true }) starts a run without prompt().
        await this.inner.waitForIdle();
      } else {
        return;
      }
    }
  }

  get sessionId(): string {
    return this.inner.sessionId;
  }

  get sessionFile(): string {
    return this.inner.sessionFile ?? "";
  }

  get cwd(): string {
    return this.inner.sessionManager.getCwd();
  }

  get streamingMessage() {
    return this.inner.agent.state?.streamingMessage;
  }

  get isStreaming(): boolean {
    return this.inner.isStreaming;
  }

  /** Whether a `!` command run through this wrapper spilled its output to `filePath`. */
  hasBashOutputPath(filePath: string): boolean {
    return this.bashOutputPaths.has(filePath);
  }

  /**
   * False from the moment shutdown() or destroy() begins, not only once the SDK
   * session is disposed: extensions may take up to the shutdown deadline to
   * handle session_shutdown, and a prompt routed here meanwhile would be lost.
   */
  isAlive(): boolean {
    return this._alive && !this.closing;
  }

  /** Explicit exit keeps its stream through cleanup, even when it starts during binding. */
  isExtensionShutdownRequested(): boolean {
    return this.extensionShutdownRequested;
  }

  /**
   * A running `!` command's output for the page, as pi's TUI draws it while it runs:
   * the lines the page shows (`liveOutputPreview()` of the last `BASH_OUTPUT_TAIL_CHARS`) at
   * most every `BASH_OUTPUT_INTERVAL_MS`, as `bash_output` snapshots a later one replaces,
   * never pi's per-chunk deltas, which a command printing megabytes would pile up in a slow stream.
   */
  private createBashOutputSnapshots(command: string): { onChunk: (chunk: string) => void; stop: () => void } {
    let tail = "";
    let timer: ReturnType<typeof setTimeout> | null = null;
    return {
      onChunk: (chunk) => {
        tail = (tail + chunk).slice(-BASH_OUTPUT_TAIL_CHARS);
        // A cut through a surrogate pair would start the tail with half a character.
        if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1);
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          this.emitPiWeb({ type: "bash_output", command, output: liveOutputPreview(tail) });
        }, BASH_OUTPUT_INTERVAL_MS);
      },
      stop: () => {
        if (timer) clearTimeout(timer);
        timer = null;
      },
    };
  }

  /** A `!` command is under way: its `user_bash` handlers, or pi running it. */
  private get shellRunning(): boolean {
    return this.inner.isBashRunning || this.userBashPending;
  }

  isRunning(): boolean {
    return this._alive && (this.pendingPromptCount > 0 || this.inner.isStreaming || this.inner.isCompacting
      || this.manualCompactionWork.size > 0 || this.shellRunning);
  }

  /**
   * True while an extension's blocking dialog is unanswered: select, confirm,
   * input, editor, or a custom overlay still open. The run is parked on a promise
   * only the user can settle, so the sidebar shows awaiting input rather than the
   * running spinner. Never true for an idle session: a custom overlay that
   * outlives its turn is not a parked run.
   */
  isAwaitingInput(): boolean {
    return this.isRunning() && this.hasBlockingUiRequest();
  }

  private hasBlockingUiRequest(): boolean {
    for (const request of this.ui.pendingUiRequests.values()) {
      if (isBlockingExtensionUiRequest(request)) return true;
    }
    return false;
  }

  /**
   * A page that has this session selected renews it (POST /api/agent/[id]/lease): the idle
   * countdown starts over at the full timeout, so a closed tab's session is reaped one idle
   * timeout after its last renewal. Not a command: lastCommand and the mutating count stay as
   * they are. A closing wrapper gets no new timer, and resetIdleTimer() leaves Stop's forced
   * deadline where it is.
   */
  renewIdleTimer(): void {
    if (!this.isAlive()) return;
    this.resetIdleTimer();
  }

  /**
   * Drop this idle wrapper when the on-disk JSONL has an entry the in-memory
   * index never saw (another pi process appended). Rechecks isRunning() so a
   * prompt that started during the probe cannot be disposed.
   */
  evictIfDiskAhead(): boolean {
    if (!this.isAlive() || this.isRunning()) return false;
    const diskLatestId = readLatestSessionEntryId(this.sessionFile);
    if (!diskLatestId || this.inner.sessionManager.getEntry(diskLatestId)) return false;
    if (this.isRunning()) return false;
    this.destroy();
    invalidateSessionListCache();
    return true;
  }

  isChatOnly(): boolean {
    return this.chatOnly;
  }

  hasSuppressedCompletionNotifications(): boolean {
    return this.suppressCompletionNotifications;
  }

  /**
   * What the debug panel shows of this wrapper: its fields and the SDK's plain getters, as
   * counts, flags and times. Never send(): that moves the idle timer, waits for extensions and
   * renders the system prompt.
   */
  getDebugSnapshot(): DebugWrapperSnapshot {
    const inner = this.inner;
    return {
      sessionId: this.sessionId,
      state: this.isAlive() ? "alive" : "closing",
      stale: false,
      subagent: this.suppressCompletionNotifications,
      chatOnly: this.chatOnly,
      createdAt: this.createdAt,
      startedAt: this.startedAt,
      closingAt: this.closingAt,
      extensions: this.extensionBindingError !== null
        ? "failed"
        : this.extensionsBound
          ? "bound"
          : this.extensionBindingPromise ? "binding" : "none",
      run: {
        running: this.isRunning(),
        streaming: inner.isStreaming === true,
        promptRunning: this.pendingPromptCount > 0,
        // The running prompt holds one count until its run ends; a queued steer or follow-up
        // drops its own at once and reads in queuedMessages instead.
        pendingPrompts: Math.max(0, this.pendingPromptCount - 1),
        bashRunning: inner.isBashRunning === true,
        compacting: inner.isCompacting === true,
        retrying: inner.isRetrying === true,
        queuedMessages: typeof inner.pendingMessageCount === "number" ? inner.pendingMessageCount : 0,
        waitingForMcp: this.mcpPromptWait !== null,
        runningTools: this.activeToolEvents.size,
        mutatingCommands: this.activeMutatingCommands,
        replacement: this.sessionReplacement,
      },
      idle: {
        timeoutMs: SESSION_IDLE_TIMEOUT_MS,
        nextCheckAt: this.idleDeadlineAt,
        lastResetAt: this.idleLastResetAt,
        forcedByStop: this.forceShutdownOnIdle && this.idleDeadlineAt !== null,
      },
      awaitingInput: this.isAwaitingInput(),
      pendingUiRequests: this.ui.pendingUiRequests.size,
      customUis: this.ui.activeCustomUis.size,
      eventListeners: this.listeners.size,
      lastEvent: this.lastEventType !== null && this.lastEventAt !== null
        ? { type: this.lastEventType, at: this.lastEventAt }
        : null,
      lastCommand: this.lastCommandType !== null && this.lastCommandAt !== null
        ? { type: this.lastCommandType, at: this.lastCommandAt }
        : null,
    };
  }

  /** The tool calls running now, for a subagent's progress (#2359); one inside a codemode script belongs to its script. */
  getActiveTools(): SubagentActiveTool[] {
    return [...this.activeToolEvents.values()].map(({ start, startedAt }) => ({
      toolName: String(start.toolName),
      args: start.args,
      elapsedMs: performance.now() - startedAt,
    }));
  }

  /** The MCP host's state for the debug panel; null without a host (Chat only, MCP unavailable). */
  getMcpDebugSnapshot(): DebugMcpHost | null {
    return this.mcpHost?.debugSnapshot?.() ?? null;
  }

  start(): void {
    this.startedAt = Date.now();
    this.unsubscribe = this.inner.subscribe((event) => {
      this.lastEventType = typeof event.type === "string" ? event.type : null;
      this.lastEventAt = Date.now();
      this.ui.scheduleExtensionFrameRender();
      if (event.type === "agent_start") {
        this.agentRunNeedsCompletion = true;
        this.lastRunAborted = false;
        this.lastRunReply = null;
      }
      if (event.type === "message_end" && event.message?.role === "assistant") this.lastRunReply = event.message;
      if (event.type === "agent_settled") this.lastRunAborted = event.aborted === true;
      if (event.type === "agent_end") {
        invalidateSessionListCache();
        // Every tool call of the run has finished; nothing is left to replay.
        this.activeToolEvents.clear();
        this.nestedToolCalls.clear();
        this.completedToolEvents.clear();
        this.pendingParallelToolCalls.clear();
      }
      // A name from setSessionName(), an extension's included: a title generated
      // in the background lands after the run's agent_end, a command's with no
      // run at all, and the sidebar would keep the old one (#1237).
      if (event.type === "session_info_changed") invalidateSessionListCache();
      this.trackActiveToolEvent(event);
      if (IDLE_RESET_EVENT_TYPES.has(event.type)) this.resetIdleTimer();
      if (event.type === "compaction_end") {
        // Prompts parked while compaction ran go out now, FIFO, whatever its outcome (as the TUI).
        this.flushParkedPrompts();
      }
      const liveEvent = event.type === "tool_execution_end"
        ? liveToolExecutionEvent(event, this.activeToolEvents.size > 0
          || (!this.inner.agent.signal?.aborted && this.pendingParallelToolCalls.size > 0))
        : event;
      this.emit(
        liveEvent.type === "message_end" ? this.withTranscriptNotices(liveEvent)
          : liveEvent.type === "agent_settled" ? this.withSubagentsActive(this.withRunNotice(liveEvent))
            : liveEvent,
      );
      if (event.type === "message_end") this.announceMessageEntry(event.message);
      if (event.type === "agent_settled") this.notifyAgentRunCompleteIfIdle();
      this.checkExtensionShutdown();
    });
    this.resetIdleTimer();
  }

  /**
   * `user_message_entry` with the entry id of a user message just delivered (the run's prompt,
   * a steer, a follow-up). pi appends the message only after emitting its `message_end`, in the
   * same synchronous step, and announces the id to no one; the chat's "New session" on that
   * message needs it before the run's end reads the file (#1746). The entry holds the very
   * message object the event carried. `timestamp` is the message's, for the page to match it.
   * `tool_result_entry` does the same for a tool result with images: a page that left their
   * data off its stream loads them by this id.
   */
  private announceMessageEntry(message: unknown): void {
    if (this.listeners.size === 0 || !isRecord(message)) return;
    const { role, toolCallId, content } = message;
    const imageResult = role === "toolResult" && typeof toolCallId === "string"
      && Array.isArray(content) && content.some((block) => isRecord(block) && block.type === "image");
    if (role !== "user" && !imageResult) return;
    queueMicrotask(() => {
      // From the leaf, where pi has just appended it: the whole branch is as long as the session.
      const manager = this.inner.sessionManager;
      for (let entry = manager.getLeafEntry(); entry; entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined) {
        if (entry.type !== "message" || (entry as SessionMessageEntry).message !== message) continue;
        this.emitPiWeb(imageResult
          ? { type: "tool_result_entry", entryId: entry.id, toolCallId }
          : { type: "user_message_entry", entryId: entry.id, timestamp: message.timestamp });
        return;
      }
    });
  }

  /**
   * An assistant `message_end` with the notices pi's TUI shows under its
   * `notices.*` settings (#1265), as `transcriptNotices` beside the message.
   * The message itself is left alone: pi writes that object to the file.
   */
  private withTranscriptNotices(event: SdkEvent<"message_end">): Extract<AgentEvent, { type: "message_end" }> {
    const message: SdkEvent<"message_end">["message"] | undefined = event.message;
    if (this.listeners.size === 0 || message?.role !== "assistant") return event;
    try {
      const manager = this.inner.sessionManager;
      const settings = readNoticeSettings(manager.getCwd());
      // The only two kinds a reply carries.
      if (!settings.cacheMisses && !settings.reasoningDrops) return event;
      const notices = shownNotices(collectLiveSessionNotices(manager, message, this.inner.modelRuntime), settings);
      return notices.length > 0 ? { ...event, transcriptNotices: notices } : event;
    } catch (error) {
      console.warn("[pi-web] transcript notices failed:", error instanceof Error ? error.message : error);
      return event;
    }
  }

  /**
   * Keep running calls and completed results for reconnect, before slimming live events.
   * The full parallel batch includes calls that have not started yet: preparation
   * can finish a call before the next start. Nested calls belong to their parent.
   */
  private trackActiveToolEvent(event: AgentSessionEvent): void {
    if (event.type === "message_end") {
      const message: SdkEvent<"message_end">["message"] | undefined = event.message;
      if (message?.role === "assistant") {
        this.pendingParallelToolCalls = parallelToolCallIds(message.content, this.inner.agent, message.stopReason);
      } else if (message?.role === "toolResult" && message.toolCallId) {
        this.completedToolEvents.delete(message.toolCallId);
        this.pendingParallelToolCalls.delete(message.toolCallId);
      }
      return;
    }
    if (event.type !== "tool_execution_start" && event.type !== "tool_execution_update" && event.type !== "tool_execution_end") return;
    const toolCallId = event.toolCallId;
    if (typeof toolCallId !== "string") return;
    if (isNestedToolExecutionEvent(event)) {
      if (event.type === "tool_execution_start") this.nestedToolCalls.set(toolCallId, { name: event.toolName, args: event.args });
      else if (event.type === "tool_execution_end") this.nestedToolCalls.delete(toolCallId);
      return;
    }
    if (event.type === "tool_execution_start") {
      this.activeToolEvents.set(toolCallId, { start: event, startedAt: performance.now() });
    } else if (event.type === "tool_execution_update") {
      const active = this.activeToolEvents.get(toolCallId);
      if (active) active.update = event;
    } else if (event.type === "tool_execution_end") {
      if (event.result) this.completedToolEvents.set(toolCallId, event);
      this.pendingParallelToolCalls.delete(toolCallId);
      this.activeToolEvents.delete(toolCallId);
      const nestedPrefix = `${toolCallId}/`;
      for (const id of this.activeToolEvents.keys()) {
        if (id.startsWith(nestedPrefix)) this.activeToolEvents.delete(id);
      }
    }
  }

  private notifyAgentRunCompleteIfIdle(): void {
    if (!this.agentRunNeedsCompletion || this.isRunning()) return;
    this.agentRunNeedsCompletion = false;
    try {
      this.onDirectTurnSettled?.(this.lastRunAborted);
    } catch (error) {
      console.error("[pi-web] could not settle the subagent turn:", error instanceof Error ? error.message : error);
    }
    // A stopped run did not finish a task, as pi's own status reporting has it: nothing to announce.
    if (this.suppressCompletionNotifications || this.lastRunAborted) return;
    // A subagent of this session is still at work: each report starts a run here, and the run
    // after the last one is the end of the task (#1434).
    if (hasUnsettledSubagentRun(this.sessionId)) return;
    try {
      const { failed = false, reply } = runNotice(this.lastRunReply);
      this.onAgentRunComplete?.(this.sessionId, this.inner.sessionManager.getSessionName(), failed, reply);
    } catch (error) {
      console.error("[pi-web] completion listener failed:", error instanceof Error ? error.message : error);
    }
  }

  /**
   * `prompt_done`, saying `aborted` when the prompt's run was stopped rather than finished, `failed`
   * when it ended on an error, else how its `reply` begins, and `subagentsActive` while a subagent under this session can still
   * start another run here.
   */
  private promptDoneEvent(): Extract<PiWebAgentEvent, { type: "prompt_done" }> {
    return this.withSubagentsActive(this.withRunNotice({ type: "prompt_done", ...(this.lastRunAborted ? { aborted: true as const } : {}) }));
  }

  /** The end of a run with what the page's notification says of it, as the push does; a stopped run is only stopped. */
  private withRunNotice<E extends { type: "prompt_done" | "agent_settled" }>(event: E): E & { failed?: true; reply?: string } {
    return this.lastRunAborted ? event : { ...event, ...runNotice(this.lastRunReply) };
  }

  /** The end of a run of this session's, marked when its subagents keep the task going: no chime yet. */
  private withSubagentsActive<E extends { type: "prompt_done" | "agent_settled" }>(event: E): E & { subagentsActive?: true } {
    return hasUnsettledSubagentRun(this.sessionId) ? { ...event, subagentsActive: true } : event;
  }

  /** Parked prompts as queue rows: a plain one is a steer, as the TUI parks Enter during compaction. */
  private parkedQueueMessages(entries: readonly ParkedPrompt[]): { steering: string[]; followUp: string[] } {
    const steering: string[] = [];
    const followUp: string[] = [];
    for (const entry of entries) {
      (entry.streamingBehavior === "followUp" ? followUp : steering).push(entry.message);
    }
    return { steering, followUp };
  }

  /**
   * Images on pi's queued steers and follow-ups. `clearQueue()` returns their
   * texts only; the full user messages (content blocks) sit in the agent's
   * private PendingMessageQueues, so read them before clearing. An extension's
   * custom message waits there too, and `clearQueue()` returns no text for it:
   * its images are not the user's to get back.
   */
  private queuedAgentImages(): Array<{ data: string; mimeType: string }> {
    const agent = this.inner.agent as unknown as {
      steeringQueue?: { messages?: readonly { role?: unknown; content?: unknown }[] };
      followUpQueue?: { messages?: readonly { role?: unknown; content?: unknown }[] };
    };
    const images: Array<{ data: string; mimeType: string }> = [];
    for (const queue of [agent.steeringQueue, agent.followUpQueue]) {
      for (const message of queue?.messages ?? []) {
        if (message.role !== "user" || !Array.isArray(message.content)) continue;
        for (const block of message.content) {
          if (!block || typeof block !== "object") continue;
          const { type, data, mimeType } = block as { type?: unknown; data?: unknown; mimeType?: unknown };
          if (type === "image" && typeof data === "string" && typeof mimeType === "string") {
            images.push({ data, mimeType });
          }
        }
      }
    }
    return images;
  }

  /** pi's own queue plus the prompts parked during compaction, as the TUI's `getAllQueuedMessages()`. */
  private mergedQueuedMessages(): { steering: string[]; followUp: string[] } {
    const parked = this.parkedQueueMessages(this.parkedDuringCompaction);
    return {
      steering: [...this.inner.getSteeringMessages(), ...parked.steering],
      followUp: [...this.inner.getFollowUpMessages(), ...parked.followUp],
    };
  }

  private emitQueueUpdate(): void {
    this.emit({ type: "queue_update", ...this.mergedQueuedMessages() });
  }

  private parkDuringCompaction(entry: ParkedPrompt): void {
    this.parkedDuringCompaction.push(entry);
    this.emitQueueUpdate();
  }

  /**
   * Take every parked prompt back (Recall, Stop), those a flush has not handed to
   * the SDK yet included: their admissions settle, the texts and images return to
   * the composer.
   */
  private recallParkedPrompts(): RecalledPrompts {
    const parked = this.parkedDuringCompaction;
    if (parked.length === 0) return { steering: [], followUp: [] };
    this.parkedDuringCompaction = [];
    for (const entry of parked) entry.settle();
    this.emitQueueUpdate();
    // A plain prompt's client waits for prompt_done; nothing ran.
    if (parked.some((entry) => entry.streamingBehavior === undefined)) this.emitPiWeb({ type: "prompt_done", aborted: true });
    const images = parked.flatMap((entry) => entry.images ?? []).map(({ data, mimeType }) => ({ data, mimeType }));
    return { ...this.parkedQueueMessages(parked), ...(images.length ? { images } : {}) };
  }

  /**
   * Deliver the prompts parked while compaction ran, FIFO: pi's TUI
   * `flushCompactionQueue()` in the wrapper. Each goes through the prompt
   * admission chain like any prompt, so the SDK decides start-or-join for one
   * submission at a time and a prompt sent after compaction_end queues behind
   * them. Each carries a `streamingBehavior` (a plain one as steer), so the
   * first starts a run when idle and the rest join it. An entry stays listed
   * until its delivery holds admission, so Recall and Stop still take it back.
   */
  private flushParkedPrompts(): void {
    for (const entry of this.parkedDuringCompaction) {
      if (entry.delivering) continue;
      entry.delivering = true;
      void this.deliverParkedPrompt(entry);
    }
  }

  private async deliverParkedPrompt(entry: ParkedPrompt): Promise<void> {
    const releaseAdmission = await this.acquirePromptAdmission();
    entry.delivering = false;
    const index = this.parkedDuringCompaction.indexOf(entry);
    if (index === -1) {
      // Recalled (Recall, Stop) while it waited.
      releaseAdmission();
      return;
    }
    this.parkedDuringCompaction.splice(index, 1);
    this.emitQueueUpdate();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      releaseAdmission();
    };
    let disposition: "handled" | "queued" | "started" | undefined;
    let failure: unknown;
    try {
      await this.inner.prompt(entry.message, {
        ...(entry.images?.length ? { images: entry.images } : {}),
        source: "rpc",
        streamingBehavior: entry.streamingBehavior ?? "steer",
        preflightResult: (result) => {
          disposition = result;
          if (result === "started") this.recordModelOnBranch();
          release();
        },
      });
      const continuation = this.waitForCompactionContinuation();
      if (continuation) await continuation;
    } catch (error) {
      failure = error;
    }
    release();
    if (failure !== undefined && disposition === undefined && isCompactionInProgressError(failure)) {
      // Another compaction started first: wait for that one's end.
      this.parkDuringCompaction(entry);
      return;
    }
    entry.settle();
    if (failure !== undefined) {
      // Refused unsent: keep it as a queue row for Recall or the next compaction end, as the TUI's restoreQueue().
      if (disposition === undefined) this.parkDuringCompaction(entry);
      this.emitPiWeb({
        type: "prompt_error",
        errorMessage: failure instanceof Error ? failure.message : String(failure),
      });
    }
    // The client of a plain prompt waits for prompt_done; the delivery that started
    // the run sends it when that run ends, one that joined a run rides that run's.
    if (disposition === "started" || (disposition !== "queued" && entry.streamingBehavior === undefined)) {
      this.emit(this.promptDoneEvent());
    }
  }

  beginExtensionBinding(): void {
    void this.ensureExtensionsBound().catch((err) => {
      console.error("[pi-web] failed to dispatch session_start to extensions:", err instanceof Error ? err.message : err);
    });
  }

  async waitUntilReady(): Promise<void> {
    await this.waitForExtensionsBound();
  }

  /**
   * The deferred model (#1240) the session still switches to once session_start has run, null
   * once it has. A model picked meanwhile (a session_start dialog may hold the binding, #1678)
   * stands, so there is none; a level picked meanwhile replaces the target's.
   */
  pendingStartupModel(): StartupModelTarget | null {
    const target = this.deferredStartupModel;
    // By name: pi refreshes the model object itself when an extension registers providers.
    const model = this.inner.model;
    if (!target || (model && `${model.provider}/${model.id}`) !== this.builtOnModel) return null;
    const thinkingLevel = this.inner.agent.state?.thinkingLevel;
    return thinkingLevel === this.builtOnThinkingLevel ? target : { ...target, thinkingLevel };
  }

  /** The model and level the session runs on, or will once its deferred switch is made. */
  startupModel(): { model?: { provider: string; id: string }; thinkingLevel?: string } {
    const pending = this.pendingStartupModel();
    const model = pending ?? this.inner.model;
    return {
      ...(model ? { model: { provider: model.provider, id: model.id } } : {}),
      thinkingLevel: pending?.thinkingLevel ?? this.inner.agent.state?.thinkingLevel,
    };
  }

  /**
   * A subagent run prompts the SDK session directly (`lib/subagent-runtime.ts`), past `send()`:
   * wait for session_start first, as a sent prompt does (a resumed child's deferred model is
   * switched to at its end, and one of its dialogs may hold it, #1678), then connect the
   * session's MCP servers. Stop (`abort`) ends the wait as it ends a sent prompt's, and so does
   * `signal`. Resolves whether the run may start.
   */
  async prepareMcpForRun(signal: AbortSignal): Promise<boolean> {
    const mcpHost = this.mcpHost;
    if (this.inner.isStreaming || (!mcpHost && (this.extensionsBound || !this.extensionBindingPromise))) {
      return !signal.aborted;
    }
    const controller = new AbortController();
    const stop = () => controller.abort();
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    const stopped = new Promise<void>((resolve) => {
      if (controller.signal.aborted) resolve();
      else controller.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    // Registered before the binding is awaited, so a Stop meanwhile already ends it.
    const waited = (async () => {
      await Promise.race([this.waitForExtensionsBound(), stopped]);
      if (mcpHost && !controller.signal.aborted) await mcpHost.prepareForPrompt(controller.signal);
    })().catch((error: unknown) => {
      console.error("[pi-web] MCP servers could not be prepared:", error instanceof Error ? error.message : error);
    });
    const wait = { controller, done: waited };
    this.mcpPromptWait = wait;
    try {
      await waited;
    } finally {
      signal.removeEventListener("abort", stop);
      if (this.mcpPromptWait === wait) this.mcpPromptWait = null;
    }
    return !controller.signal.aborted;
  }

  private ensureExtensionsBound(): Promise<void> {
    if (this.extensionsBound) return Promise.resolve();
    if (this.extensionBindingPromise) return this.extensionBindingPromise;

    this.extensionBindingError = null;
    this.extensionBindingPromise = (async () => {
      if (!this._alive) return;
      const uiContext = this.ui.createExtensionUiContext();
      if (typeof this.inner.bindExtensions === "function") {
        const bindExtensions = this.inner.bindExtensions as (bindings: {
          uiContext?: ExtensionUiContextLike;
          mode?: typeof EXTENSION_MODE;
          commandContextActions?: ExtensionCommandContextActionsLike;
          shutdownHandler?: () => void;
          onError?: (error: { extensionPath: string; event: string; error: string }) => void;
        }) => Promise<void>;
        await bindExtensions.call(this.inner, {
          uiContext,
          mode: EXTENSION_MODE,
          commandContextActions: this.createExtensionCommandContextActions(),
          shutdownHandler: () => {
            this.extensionShutdownRequested = true;
            this.checkExtensionShutdown();
          },
          onError: (error) => this.emitPiWeb({
            type: "extension_error",
            extensionPath: error.extensionPath,
            event: error.event,
            error: error.error,
          }),
        });
      } else {
        this.inner.extensionRunner.setUIContext?.(uiContext, EXTENSION_MODE);
      }
      // Not on a closing wrapper: what it would write lands in a session being shut down,
      // perhaps after a replacement took the file.
      if (this._alive && !this.closing) await this.afterSessionStart?.();
      this.extensionsBound = true;
      this.ui.rememberCwdWebCards();
      console.log(`[pi-web] session_start dispatched to extensions for session ${this.inner.sessionId}`);
    })().catch((err) => {
      this.extensionBindingError = err;
      throw err;
    }).finally(() => {
      this.deferredStartupModel = null;
      this.checkExtensionShutdown();
    });

    return this.extensionBindingPromise;
  }

  /** Defer out of the extension callback, including session_start, before awaiting binding. */
  private checkExtensionShutdown(): void {
    if (!this.extensionShutdownRequested) return;
    queueMicrotask(() => {
      if (!this.isAlive() || this.isRunning() || this.activeMutatingCommands > 0) return;
      void this.shutdown().catch((error) => {
        console.error("[pi-web] extension-requested shutdown failed:", error);
      });
    });
  }

  private async waitForExtensionsBound(): Promise<void> {
    try {
      if (this.extensionBindingPromise) await this.extensionBindingPromise;
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
    if (this.extensionBindingError) {
      throw this.extensionBindingError instanceof Error
        ? this.extensionBindingError
        : new Error(String(this.extensionBindingError));
    }
  }

  /** The extension command a prompt runs as its handler (`_tryExecuteExtensionCommand`), if any. */
  private extensionCommandForPrompt(text: string): McpCommandCandidate | undefined {
    if (!text.startsWith("/")) return undefined;
    const space = text.indexOf(" ");
    const name = space === -1 ? text.slice(1) : text.slice(1, space);
    return name === "" ? undefined : this.extensionCommandCandidates().find((command) => command.name === name);
  }

  /** The session's extension commands as pi looks them up: by invocation name, with the extension's path. */
  private extensionCommandCandidates(): McpCommandCandidate[] {
    try {
      return this.inner.extensionRunner.getRegisteredCommands().map((command) => ({
        name: command.invocationName,
        sourceInfo: command.sourceInfo,
      }));
    } catch {
      // Unreadable: treat the prompt as one that may start a run, as before.
      return [];
    }
  }

  /**
   * get_state waits for the binding, so a fresh session reports the model and prompt its
   * session_start handlers left, but not past a blocking dialog one of them waits on: the dialog
   * reaches the page only through the event stream, which a fresh composer opens once
   * /api/agent/new has answered with this state (#1678). It then reports the state as it is.
   * startRpcSession() waits the same way for a deferred model's switch.
   */
  async waitForStateRead(): Promise<void> {
    if (this.extensionsBound || !this.extensionBindingPromise) return this.waitForExtensionsBound();
    if (this.hasBlockingUiRequest()) return;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    this.blockingUiWaiters.add(release);
    try {
      await Promise.race([this.waitForExtensionsBound(), blocked]);
    } finally {
      this.blockingUiWaiters.delete(release);
    }
  }


  private async withFinalIdleReset<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } finally {
      this.resetIdleTimer();
    }
  }

  /** Apply a coding tool selection; `carry` defaults to the tools active now. */
  setActiveToolSelection(toolNames: string[], carry: readonly string[] = this.inner.getActiveToolNames()): void {
    this.inner.setActiveToolsByName(resolveActiveToolNames(this.inner, toolNames, carry));
  }

  /**
   * pi restores the target branch's loadout from its transcript when it navigates the tree,
   * which can bring back coding tools the pinned preset leaves out and drop codemode, so a
   * normal session applies its selection again when the set changed, and otherwise keeps the
   * order the prompt was in. Chat only declares no tools, and a subagent's tools are fixed by
   * its profile; both keep what pi restored.
   */
  private async navigateTreeKeepingToolSelection(
    targetId: string,
    options: NavigateTreeOptions,
  ): Promise<{ cancelled: boolean }> {
    const activeBefore = this.inner.getActiveToolNames();
    const result = await this.inner.navigateTree(targetId, options);
    if (result.cancelled || this.chatOnly) return { cancelled: result.cancelled };

    const entries = this.inner.sessionManager.getEntries();
    if (!readSubagentSessionResources(entries)) {
      const activeAfter = this.inner.getActiveToolNames();
      const isToolChanged = activeBefore.length !== activeAfter.length
        || activeBefore.some((name) => !activeAfter.includes(name));
      if (isToolChanged) {
        this.setActiveToolSelection(
          readSessionToolSelection(entries) ?? activeAfter,
          [...activeAfter, ...activeBefore.filter((name) => SESSION_TOOL_NAMES.has(name))],
        );
      }
    }
    return { cancelled: false };
  }

  /**
   * When a prompt starts a run, make the branch record the model the session runs on. A
   * `model_change` made on a branch that an edit-and-resend or a tree move then left stays
   * on that dead branch, and a side chat or a reopened session reads the model from the
   * branch's latest `model_change` (#1715). Called from pi's `preflightResult("started")`,
   * right before pi's own `_recordSelection()`, which records only virtual selections
   * because its resume also reads the latest response's model, which pi-web does not.
   */
  private recordModelOnBranch(): void {
    const model = this.inner.model;
    if (!model) return;
    const manager = this.inner.sessionManager;
    const recorded = getLatestModelChange(manager.getBranch());
    if (!recorded || (recorded.provider === model.provider && recorded.modelId === model.id)) return;
    manager.appendModelChange(model.provider, model.id);
  }

  /** The first prompt names a side chat that still has the name it started with. */
  private nameSideChat(message: unknown): void {
    if (this.inner.sessionManager.getSessionName() !== SIDE_SESSION_NAME || typeof message !== "string") return;
    const name = sideChatNameFrom(message);
    if (!name) return;
    this.inner.setSessionName(name);
    invalidateSessionListCache();
  }

  /** A copy of a side chat would be read as one, or show its parent's history as a new session. */
  private refuseForkOfSideChat(): void {
    if (hasSideMetadata(this.inner.sessionManager.getEntries())) {
      throw refusal("A side chat cannot be forked", 409);
    }
  }

  /**
   * An extension command opens a dialog or a custom UI for itself: the person just typed the
   * command, and no run waits for it. pi runs a command typed mid-run at once, so `isStreaming`
   * alone would count its UI as the run's. A run the command started itself (sendUserMessage while
   * idle) opens its own.
   */
  private isCommandsOwnUi(): boolean {
    const command = commandPromptScope.getStore();
    return command?.wrapper === this && (command.duringRun || !this.inner.isStreaming);
  }

  /**
   * A main session's run parked on a dialog until the person answers: pushed once per request
   * if it is still unanswered after the delay, so whoever sits at the page is not alerted.
   * Nothing else is: a command's own dialog (the person just typed it), a dialog with a timeout
   * (it answers itself, the run goes on), a custom UI pi would not report blocked, a side chat's
   * or subagent's.
   */
  private scheduleAwaitingInputPush(request: BlockingExtensionUiRequest): void {
    if (!this.onAwaitingInput || this.suppressCompletionNotifications || !this.inner.isStreaming) return;
    if (this.isCommandsOwnUi()) return;
    if (this.awaitingInputPushes.has(request.id)) return;
    if ("expiresAt" in request && request.expiresAt !== undefined) return;
    if (this.ui.blockedMessage(request) === undefined) return;
    for (const [id, timer] of this.awaitingInputPushes) {
      if (timer === null && !this.ui.pendingUiRequests.has(id)) this.awaitingInputPushes.delete(id);
    }
    const timer = setTimeout(() => {
      this.awaitingInputPushes.set(request.id, null);
      const open = this.ui.pendingUiRequests.get(request.id);
      if (!this._alive || !open || !isBlockingExtensionUiRequest(open) || !this.isAwaitingInput()) return;
      const message = this.ui.blockedMessage(open);
      if (message === undefined) return;
      try {
        this.onAwaitingInput?.(this.sessionId, this.inner.sessionManager.getSessionName(), request.id, message);
      } catch (error) {
        console.error("[pi-web] awaiting-input listener failed:", error instanceof Error ? error.message : error);
      }
    }, this.awaitingInputPushDelayMs);
    timer.unref?.();
    this.awaitingInputPushes.set(request.id, timer);
  }

  /** An event pi-web adds to pi's own, in the shape the browser reads (`lib/agent-events.ts`). */
  private emitPiWeb(event: PiWebAgentEvent): void {
    this.emit(event);
  }

  private emit(event: AgentEvent): void {
    // A session_start handler that throws as the session starts is one of its startup issues, as
    // pi's TUI shows it then: every stream the page opens hears it, not only one open at that moment.
    if (event.type === "extension_error" && event.event === "session_start" && this.startupNotices && !this.extensionsBound) {
      const message = extensionErrorMessage(event.extensionPath, String(event.error));
      console.warn(`[pi-web] session ${this.sessionId}: ${message}`);
      this.notifyIssue({ type: "error", message });
      return;
    }
    // So is what an extension says with ctx.ui.notify() then: pi's TUI shows it as the session
    // opens, while no page has subscribed yet here.
    if (
      event.type === "extension_ui_request"
      && event.method === "notify"
      && this.startupNotices
      && !this.extensionsBound
      && this.startupNotices.length < STARTUP_NOTICE_LIMIT
      && !this.startupNotices.includes(event)
    ) {
      this.startupNotices.push(event);
    }
    if (
      event.type === "extension_ui_request"
      && this.blockingUiWaiters.size > 0
      && isBlockingExtensionUiRequest(event)
    ) {
      for (const release of this.blockingUiWaiters) release();
    }
    if (event.type === "extension_ui_request" && isBlockingExtensionUiRequest(event)) this.scheduleAwaitingInputPush(event);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error(
          `[pi-web] failed to deliver ${event.type} event:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }

  private async acquirePromptAdmission(): Promise<() => void> {
    const previous = this.promptAdmissionTail;
    let release!: () => void;
    this.promptAdmissionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    return release;
  }

  /**
   * Stop's forced shutdown is for what it stopped: the run (a pending prompt, streaming,
   * compacting), with `abort_bash` the `!` command too. Once that is idle, a healthy command
   * beside it keeps the normal idle timer, which leases move.
   */
  private releaseForcedShutdownOnceStopped(): void {
    const stoppedWorkRunning = this.pendingPromptCount > 0 || this.inner.isStreaming || this.inner.isCompacting
      || (this.forceShutdownCoversShell && this.shellRunning);
    if (this._alive && stoppedWorkRunning) return;
    this.forceShutdownOnIdle = false;
    this.forceShutdownCoversShell = false;
  }

  private resetIdleTimer(): void {
    if (!this._alive) {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleDeadlineAt = null;
      return;
    }
    this.releaseForcedShutdownOnceStopped();
    // A stuck user reloads, reopens the session or presses Stop again, and
    // each of those commands lands here. Moving the forced deadline for them
    // would keep a run that Stop cannot unwind alive indefinitely.
    if (this.forceShutdownOnIdle && this.forcedIdleTimerArmed) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    // A resolved timeout of 0 disables idle shutdown, but a run that Stop could
    // not unwind is still reaped after the default delay; otherwise it stays
    // running until the server restarts (#656).
    const timeoutMs = SESSION_IDLE_TIMEOUT_MS
      || (this.forceShutdownOnIdle ? DEFAULT_SESSION_IDLE_TIMEOUT_MS : 0);
    this.forcedIdleTimerArmed = timeoutMs !== 0 && this.forceShutdownOnIdle;
    this.idleLastResetAt = Date.now();
    if (timeoutMs === 0) {
      this.idleDeadlineAt = null;
      return;
    }
    this.idleDeadlineAt = this.idleLastResetAt + timeoutMs;
    this.idleTimer = setTimeout(() => {
      this.idleDeadlineAt = null;
      // A subagent run that waits for a slot (or its MCP servers) holds this SDK session and will
      // prompt it: disposing it now would leave that run on a dead session that records nothing (#1590).
      if (!this.forceShutdownOnIdle && (this.isRunning() || getLiveSubagentStatus(this.sessionId) !== undefined || hasActiveSessionLivenessProvider({
        sessionId: this.sessionId,
        sessionFile: this.sessionFile || undefined,
      }))) {
        this.resetIdleTimer();
        return;
      }
      void this.shutdown().catch((error) => {
        console.error("[pi-web] failed to shut down idle session:", error instanceof Error ? error.message : error);
      });
    }, timeoutMs);
  }

  private persistBashOnlySession(): void {
    const manager = this.inner.sessionManager;
    const sessionFile = manager.getSessionFile();
    if (!sessionFile || existsSync(sessionFile)) return;
    if (!writeUnflushedSession(manager, sessionFile)) return;

    // Pi delays the first flush until a user or assistant message exists.
    // A leading shell command is neither. setSessionFile() reloads the file
    // just written, after which pi appends to it instead of creating it; the
    // leaf it sets, the last entry, is where it was: with no message yet the
    // session has no branches.
    manager.setSessionFile(sessionFile);
    cacheSessionPath(this.inner.sessionId, sessionFile);
  }

  /** What an opening event stream sends right after `connected`: the extensions' footer, header, status items and widgets there are now. */
  extensionDisplayEvents(): ServerAgentEvent[] {
    return this.ui.extensionDisplayEvents();
  }

  onEvent(listener: EventListener): () => void {
    if (this.extensionShutdownComplete) {
      listener({ type: "session_ended", sessionId: this.sessionId });
      return () => {};
    }
    // Before the listener joins: lines a skipped draw reports now went to no one before.
    this.ui.renderStaleExtensionFrames();
    this.listeners.add(listener);
    if (this.replacedBy) listener({ type: "session_replaced", sessionId: this.sessionId, newSessionId: this.replacedBy });
    for (const event of this.ui.pendingUiRequests.values()) listener(event);
    // A replayed start says how long the call has run (`elapsedMs`, this process's clock): the
    // page's live elapsed time on its card counts from the start it saw, which a reload missed.
    const now = performance.now();
    for (const { start, startedAt, update } of this.activeToolEvents.values()) {
      listener({ ...start, elapsedMs: Math.max(0, Math.round(now - startedAt)) });
      if (update) listener(update);
    }
    for (const event of this.completedToolEvents.values()) listener(event);
    for (const event of this.startupNotices ?? []) listener(event);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onDestroy(cb: () => void): void {
    this.onDestroyCallback = cb;
  }

  /**
   * Resolves `true` once the SDK session is disposed, or `false` after `timeoutMs`:
   * session_shutdown hooks are bounded, but a dispose() may still not return.
   */
  waitUntilDisposed(timeoutMs: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    });
    return Promise.race([this.disposed.then(() => true), timedOut]).finally(() => clearTimeout(timer));
  }

  private async withSessionReplacement<T>(
    replacement: "fork" | "clone",
    operation: () => Promise<T>,
  ): Promise<T> {
    if (this.sessionReplacement) throw refusal("Session is already being copied", 409);
    this.sessionReplacement = replacement;
    try {
      return await operation();
    } finally {
      if (this._alive) this.sessionReplacement = null;
    }
  }

  private isSessionRunningForReplacement(): boolean {
    return this.shellRunning
      || this.inner.isStreaming
      || this.inner.isCompacting
      || this.pendingPromptCount > 0;
  }

  private async shutdownAfterSessionReplacement(replacement: "fork" | "clone" | "new"): Promise<void> {
    try {
      await this.shutdown();
    } catch (error) {
      console.error(
        `[pi-web] ${replacement} succeeded, but source session shutdown failed:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  async send(command: Record<string, unknown>): Promise<unknown> {
    const type = command.type as string;
    // A status read (the chat's reconciliation, every few seconds while it runs) would hide the
    // last command that did something; it never resets the idle timer either.
    if (type !== "get_state") {
      this.lastCommandType = typeof type === "string" ? type : null;
      this.lastCommandAt = Date.now();
    }
    const rule = commandRule(type);
    const allowedDuringReplacement = rule.readOnly === true;
    if (this.sessionReplacement && !allowedDuringReplacement) {
      throw refusal("Session is being copied to a new session", 409);
    }
    if (rule.copiesSession && this.activeMutatingCommands > 0) {
      throw refusal(`Cannot ${type} while another session command is running`, 409);
    }

    const tracksMutation = !allowedDuringReplacement;
    if (tracksMutation) this.activeMutatingCommands += 1;
    // A prompt counts from its arrival: a `!` sent right after it must not start
    // while it waits on the extensions or its admission, and then refuse it.
    let arrivingPrompt = type === "prompt";
    if (arrivingPrompt) this.arrivingPromptCount += 1;
    const promptCounted = () => {
      if (!arrivingPrompt) return;
      arrivingPrompt = false;
      this.arrivingPromptCount -= 1;
    };

    try {
      // Status reconciliation must not postpone forced cleanup after Stop.
      if (type !== "get_state") this.resetIdleTimer();
      if (rule.waitsForExtensions) await this.waitForExtensionsBound();
      else if (type === "get_state") await this.waitForStateRead();
      if (this.sessionReplacement && !allowedDuringReplacement) {
        throw refusal("Session is being copied to a new session", 409);
      }

      if (rule.carriesImages) {
        const imageError = validateAgentImages(command.images);
        if (imageError) throw refusal(imageError, 400);
      }
      // A session whose folder was deleted outside pi-web stays readable, but a
      // run there would reach the model only for its tools to fail (and `write`
      // to recreate the folder). The pi CLI asks to continue elsewhere or fork
      // instead; refuse as /api/agent/new does, and the composer offers the fork.
      // (A `!` command already refuses.) Typed, so the route names the folder for
      // the composer (#1422).
      if (type === "prompt" && !existsSync(this.cwd)) {
        throw cwdMissingError(this.cwd);
      }

      // Every command's promise is awaited here, never returned: the `finally` below
      // releases what the command holds (its arrival, the session-command count),
      // and a returned promise would run it before the command ends.
      switch (type) {
      case "prompt":
        return await this.runPrompt(command, promptCounted);

      case "abort": {
        this.forceShutdownOnIdle = true;
        // Arm the forced cleanup now: the reset above ran before this flag,
        // and the final reset only runs once the SDK run has unwound.
        this.resetIdleTimer();
        // Stop must unwind extension commands that have not started the agent yet.
        this.ui.stopExtensionUi(new DOMException("Extension UI cancelled by Stop", "AbortError"));
        // A prompt still waiting for MCP servers is withdrawn before it starts a run.
        if (this.mcpPromptWait) {
          const wait = this.mcpPromptWait;
          wait.controller.abort();
          await wait.done;
        }
        // pi's TUI clears every queue before it aborts (Esc, `restoreQueuedMessagesToEditor`)
        // and puts the texts in the editor: left queued, a steer the stopped run would
        // take at its next turn boundary was still sent, and the rest went out with the
        // next prompt. Prompts parked behind a compaction come back too: Stop ends the
        // compaction, whose end would send them.
        const agentImages = this.queuedAgentImages();
        const cleared = this.inner.clearQueue();
        const recalled = this.recallParkedPrompts();
        try {
          await this.withFinalIdleReset(() => this.inner.abort());
          const steering = [...cleared.steering, ...recalled.steering];
          const followUp = [...cleared.followUp, ...recalled.followUp];
          if (!steering.length && !followUp.length) return null;
          const images = [...agentImages, ...(recalled.images ?? [])];
          return { steering, followUp, ...(images.length ? { images } : {}) };
        } finally {
          this.releaseForcedShutdownOnceStopped();
        }
      }

      case "get_state":
        return await this.runGetState();

      case "set_model": {
        const { provider, modelId } = command as { provider: string; modelId: string };
        // As pi's /model, which refreshes before listing: re-read models.json even for a known id,
        // so reselecting a model applies a saved edit of it (#1273). Like the TUI, a failed or
        // timed-out refresh leaves the cached definitions in use.
        await this.inner.modelRuntime.refresh({
          allowNetwork: false,
          providers: [provider],
          signal: AbortSignal.timeout(MODEL_REFRESH_TIMEOUT_MS),
        }).catch(() => undefined);
        const model = this.inner.modelRuntime.getModel(provider, modelId);
        if (!model) {
          throw this.chatOnly && findDeferredModel(this.inner.modelRuntime as ModelRuntime, provider, modelId)
            ? chatOnlyExtensionModelError(provider, modelId)
            : refusal(`Model not found: ${provider}/${modelId}`, 400);
        }
        const previous = this.inner.model;
        // Reselecting an unchanged model writes nothing.
        if (isDeepStrictEqual(previous, model)) return { id: model.id, provider: model.provider };
        const sameId = previous?.provider === model.provider && previous.id === model.id;
        const thinkingLevel = this.inner.agent.state?.thinkingLevel;
        await this.inner.setModel(model);
        // A reselect to apply an edit is not a new model choice: keep the level (clamped by the SDK).
        if (sameId && thinkingLevel) this.inner.setThinkingLevel(thinkingLevel);
        void this.warnAnthropicExtraUsage();
        invalidateModelsCache();
        invalidateSessionListCache();
        return { id: model.id, provider: model.provider };
      }

      case "fork":
        return await this.runFork(command);

      case "fork_branch":
        return await this.runForkBranch(command);

      case "clone":
        return await this.runClone(command);

      case "navigate_tree": {
        if (this.shellRunning) {
          throw refusal("Cannot navigate while a shell command is running", 409);
        }
        // pi's navigateTree() asks `session_before_tree` handlers first: an earlier Stop
        // must not close their dialog before it shows. A Stop while it waits still lets the
        // move through (pi moves inside navigateTree() right after the hook); the page shows
        // Stop then only when a prompt was sent while the dialog waited.
        this.ui.renewExtensionUiStop();
        return await this.navigateTreeKeepingToolSelection(command.targetId as string, {});
      }

      case "set_thinking_level": {
        const level = command.level as string;
        this.inner.setThinkingLevel(level);
        // setThinkingLevel clamps xhigh→high for models where supportsXhigh()===false.
        // If the model has DeepSeek thinking compat (reasoningEffortMap maps xhigh→max),
        // force the state back so the compat layer can use it correctly.
        if (level === "xhigh" && (this.inner.model as { compat?: { thinkingFormat?: string } } | null)?.compat?.thinkingFormat === "deepseek" && this.inner.agent?.state) {
          this.inner.agent.state.thinkingLevel = "xhigh";
        }
        invalidateSessionListCache();
        return null;
      }

      case "compact": {
        // `session_before_compact` handlers may ask too: an earlier Stop must not close their dialog.
        this.ui.renewExtensionUiStop();
        try {
          return await this.withFinalIdleReset(() =>
            (this.compactWithoutContinuation ?? this.inner.compact.bind(this.inner))(command.customInstructions as string | undefined)
          );
        } finally {
          invalidateSessionListCache();
        }
      }

      case "set_session_name": {
        const name = (command.name as string | undefined)?.trim();
        if (!name) throw refusal("Session name cannot be empty", 400);
        this.inner.setSessionName(name);
        invalidateSessionListCache();
        return null;
      }

      case "get_session_stats": {
        return {
          ...this.inner.getSessionStats(),
          sessionName: this.inner.sessionManager.getSessionName(),
        };
      }

      case "get_last_assistant_text": {
        return { text: this.inner.getLastAssistantText() ?? "" };
      }

      case "set_auto_compaction": {
        this.inner.setAutoCompactionEnabled(command.enabled as boolean);
        return null;
      }

      case "clear_queue": {
        // Full clear only: pi has no single-item dequeue, and clear+requeue
        // races against the agent loop pulling messages mid-flight. Prompts
        // parked during compaction come back too, as the TUI's clearAllQueues().
        const agentImages = this.queuedAgentImages();
        const cleared = this.inner.clearQueue();
        const recalled = this.recallParkedPrompts();
        const images = [...agentImages, ...(recalled.images ?? [])];
        return {
          steering: [...cleared.steering, ...recalled.steering],
          followUp: [...cleared.followUp, ...recalled.followUp],
          ...(images.length ? { images } : {}),
        };
      }

      case "steer": {
        const steerImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        await this.inner.steer(command.message as string, steerImages?.length ? steerImages : undefined);
        return null;
      }

      case "follow_up": {
        const followImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
        await this.inner.followUp(command.message as string, followImages?.length ? followImages : undefined);
        return null;
      }

      case "get_tools": {
        // A hidden tool is withdrawn: pi ignores it when setting the active tools.
        const all: ToolInfo[] = this.inner.getAllTools().filter((t) => t.exposure !== "hidden");
        const active = new Set<string>(this.inner.getActiveToolNames());
        // The definition's description is not always what the model gets: `prepareLoadout`
        // hooks rewrite the declared ones (codemode notes what a script call to a tool resolves to).
        const declared = new Map((this.inner.agent.state?.tools ?? []).map((t) => [t.name, t.description]));
        // Active and callable, but requests leave the declaration out: codemode's "only" mode
        // does this to active `direct` tools. The set is private to pi 0.99's AgentSession.
        const hiddenDeclarations: unknown = Reflect.get(this.inner, "_hiddenDeclarations");
        const hidden = hiddenDeclarations instanceof Set ? hiddenDeclarations : new Set<unknown>();
        return all.map((t) => ({
          ...t,
          description: declared.get(t.name) ?? t.description,
          active: active.has(t.name),
          declarationHidden: hidden.has(t.name),
        }));
      }

      case "get_argument_completions": {
        const name = command.name;
        const prefix = command.prefix;
        if (typeof name !== "string" || typeof prefix !== "string") {
          throw refusal("name and prefix must be strings", 400);
        }
        const registered = this.inner.extensionRunner.getCommand(name);
        const getCompletions = registered?.getArgumentCompletions;
        return getCompletions ? await getCompletions(prefix) : null;
      }

      case "get_commands": {
        const commands: SlashCommandInfo[] = [];
        for (const registered of this.inner.extensionRunner.getRegisteredCommands()) {
          commands.push({
            name: registered.invocationName,
            description: registered.description,
            source: "extension",
            sourceInfo: registered.sourceInfo,
          });
        }
        for (const template of this.inner.promptTemplates) {
          commands.push({
            name: template.name,
            description: template.description,
            ...(template.argumentHint ? { argumentHint: template.argumentHint } : {}),
            source: "prompt",
            sourceInfo: template.sourceInfo,
          });
        }
        for (const skill of this.inner.resourceLoader.getSkills().skills) {
          commands.push({
            name: `skill:${skill.name}`,
            description: skill.description,
            source: "skill",
            sourceInfo: skill.sourceInfo,
          });
        }
        return { commands };
      }

      case "set_tools": {
        const toolNames = command.toolNames as string[];
        this.setActiveToolSelection(toolNames);
        return null;
      }

      case "reload":
        return await this.runReload();

      case "abort_compaction": {
        this.inner.abortCompaction();
        return null;
      }

      case "extension_ui_response": {
        this.ui.resolveExtensionUiResponse(command as ExtensionUiResponse);
        return null;
      }

      case "extension_ui_input":
      case "custom_ui_message":
      case "custom_ui_result": {
        this.ui.takeCustomUiInput(command as CustomUiInput);
        return null;
      }

      case "custom_ui_inputs": {
        for (const input of command.inputs as CustomUiInput[]) this.ui.takeCustomUiInput(input);
        return null;
      }

      case "extension_ui_resize": {
        this.ui.resizeCustomUi(command.id, command.columns, command.rows);
        return null;
      }

      case "extension_footer_resize": {
        this.ui.resizeExtensionFooter(command.columns);
        return null;
      }

      case "dismiss_editor_suggestion": {
        this.ui.dismissEditorSuggestion(command.text);
        return null;
      }

      case "set_auto_retry": {
        this.inner.setAutoRetryEnabled(command.enabled as boolean);
        return null;
      }

      case "bash":
        return await this.runBash(command);

      case "abort_bash": {
        this.forceShutdownOnIdle = true;
        this.forceShutdownCoversShell = true;
        this.resetIdleTimer();
        this.inner.abortBash();
        return null;
      }

        default:
          throw refusal(`Unsupported command: ${type}`, 400);
      }
    } finally {
      promptCounted();
      if (tracksMutation) this.activeMutatingCommands = Math.max(0, this.activeMutatingCommands - 1);
      // A command can change what a footer reads with no session event to say so: pi tells only
      // the extensions of a model picked while idle (`model_select`).
      if (tracksMutation) this.ui.scheduleExtensionFrameRender();
      this.checkExtensionShutdown();
    }
  }

  /** `prompt`: admits the submission, expands its session references, parks it behind a manual compaction, and either starts a run or joins the one streaming. */
  private async runPrompt(command: Record<string, unknown>, promptCounted: () => void): Promise<unknown> {
    // Serialize only admission. Once the preceding prompt has either
    // passed or failed preflight, the SDK can atomically decide whether
    // this submission starts a run or joins its streaming queue.
    const releaseAdmission = await this.acquirePromptAdmission();
    try {
      // The composer's # session references (`[title](#session:uuid)`) expand
      // here, once: the model, a parked prompt and the transcript all see the
      // same expanded content (lib/session-reference.ts). Protected tokens
      // (inside code or escaped) stay as text. After admission, so a prompt
      // whose referenced file is still being read is never overtaken by one
      // sent after it; inside the try, so a failed read releases admission.
      const promptMessage = await expandSessionReferences(
        command.message as string,
        (id, maxChars) => resolveSessionReferenceForSend(
          id,
          {
            openSessionManager,
            // A cached path can outlive its file: opening it would quote an
            // empty new session instead of saying the file is gone.
            resolveSessionPath: async (id) => {
              const filePath = await resolveSessionPath(id);
              return filePath && existsSync(filePath) ? filePath : null;
            },
            // The block's tooltip reads this, so it matches the sidebar's own
            // "last changed" for the same session.
            modifiedAt: async (filePath) => statSync(filePath).mtime.toISOString(),
          },
          maxChars,
        ),
      );
      // A steer or follow-up joins the run beside a `!` command, as pi's TUI
      // queues it; only a prompt that would start a run waits for the command.
      if (this.shellRunning && !(command.streamingBehavior && this.inner.isStreaming)) {
        throw refusal("Cannot send a prompt while a shell command is running", 409);
      }
      if (this.sideChat) this.nameSideChat(command.message);
      const model = this.inner.model;
      if (this.chatOnlyExtensionModel && !(model && this.inner.modelRuntime.getModel(model.provider, model.id))) {
        throw chatOnlyExtensionModelError(this.chatOnlyExtensionModel.provider, this.chatOnlyExtensionModel.id);
      }
      this.ui.renewExtensionUiStop();
      const promptImages = command.images as Array<{ type: "image"; data: string; mimeType: string }> | undefined;
      const streamingBehavior = command.streamingBehavior as "steer" | "followUp" | undefined;
      let preflightAccepted = false;
      let preflightSettled = false;
      let promptSettled = false;
      // A prompt parked behind compaction is answered with `{ queued: true }`:
      // the message is not a sent one yet.
      let parked = false;
      let acceptPreflight!: () => void;
      let rejectPreflight!: (error: unknown) => void;
      const preflight = new Promise<void>((resolve, reject) => {
        // Acceptance owes no completion: only a run does, and its agent_start says so.
        // An extension command pi handles, or input an extension swallows, starts
        // none, and a run the command starts itself may begin after this (#1345).
        acceptPreflight = () => {
          preflightAccepted = true;
          if (preflightSettled) return;
          preflightSettled = true;
          resolve();
        };
        rejectPreflight = (error) => {
          if (preflightSettled) return;
          preflightSettled = true;
          reject(error);
        };
      });
      const finishPrompt = () => {
        if (promptSettled) return;
        promptSettled = true;
        this.pendingPromptCount = Math.max(0, this.pendingPromptCount - 1);
        this.resetIdleTimer();
        this.notifyAgentRunCompleteIfIdle();
        this.checkExtensionShutdown();
      };

      this.pendingPromptCount += 1;
      promptCounted();
      // A prompt that may start a run first connects the session's MCP servers and
      // waits for the ones still connecting. The SDK runs before_agent_start before a
      // run has an abort signal, so Stop is honoured here: it ends the wait, and the
      // message is rejected unsent, which returns it to the composer. pi runs an
      // extension command before anything else and starts no run for it: another
      // extension's command skips this, and the built-in `/mcp`, which acts on the
      // registered servers, registers them without waiting (`mcpPromptPreparation()`).
      const mcpPreparation = this.mcpHost && !this.inner.isStreaming
        ? mcpPromptPreparation(typeof command.message === "string" ? command.message : "", this.extensionCommandCandidates())
        : "none";
      if (this.mcpHost && mcpPreparation !== "none") {
        const controller = new AbortController();
        const waited = this.mcpHost.prepareForPrompt(controller.signal, { wait: mcpPreparation === "wait" })
          .catch((error: unknown) => {
            console.error("[pi-web] MCP servers could not be prepared:", error instanceof Error ? error.message : error);
          })
          .then(() => {
            if (!controller.signal.aborted) return;
            finishPrompt();
            throw refusal(MCP_WAIT_STOPPED_MESSAGE, 409);
          });
        const wait = { controller, done: waited.then(() => undefined, () => undefined) };
        this.mcpPromptWait = wait;
        try {
          await waited;
        } finally {
          if (this.mcpPromptWait === wait) this.mcpPromptWait = null;
        }
      }
      // A new prompt, not one queued into a run: what an earlier run's Stop or error said is over.
      // Not at acceptance: pi accepts a command that awaits a run of its own after that
      // run settled, and the run's Stop must still keep its push and chime away.
      if (!streamingBehavior) {
        this.lastRunAborted = false;
        this.lastRunReply = null;
      }
      // A long-lived custom() the command opens hands the prompt back: the POST is
      // answered, the count released and prompt_done sent once, while pi's prompt()
      // goes on waiting for the handler, which returns when that UI closes.
      let released = false;
      const releasePrompt = () => {
        if (released || promptSettled) return;
        released = true;
        acceptPreflight();
        finishPrompt();
        if (!streamingBehavior) this.emit(this.promptDoneEvent());
      };
      const runPrompt = () => this.inner.prompt(promptMessage, {
        ...(promptImages?.length ? { images: promptImages } : {}),
        ...(streamingBehavior ? { streamingBehavior } : {}),
        source: "rpc",
        // Match pi's RPC contract: acknowledge only after synchronous prompt
        // validation and extension preflight have accepted the submission.
        // Every disposition (handled, queued, started) is an acceptance; a
        // rejected prompt never calls this and rejects `prompt` instead.
        preflightResult: (disposition) => {
          if (disposition === "started") this.recordModelOnBranch();
          acceptPreflight();
        },
      });
      let prompt: Promise<void>;
      try {
        const command = this.extensionCommandForPrompt(promptMessage);
        prompt = command
          ? commandPromptScope.run({ wrapper: this, command, release: releasePrompt, duringRun: this.inner.isStreaming }, runPrompt)
          : runPrompt();
      } catch (error) {
        finishPrompt();
        throw error;
      }

      void prompt.then(async () => {
        // Compatibility fallback if a future SDK resolves without invoking
        // the internal callback. This waits for the run, but never acks early.
        acceptPreflight();
        const continuation = this.waitForCompactionContinuation();
        if (continuation) await continuation;
        finishPrompt();
        if (!streamingBehavior && !released) this.emit(this.promptDoneEvent());
      }, (error) => {
        // pi's SDK refuses prompts while a manual compaction runs. Park the
        // submission and flush it at compaction end (the TUI's
        // compactionQueuedMessages). An extension command typed meanwhile
        // still runs: the SDK executes commands before it refuses. The parked
        // prompt keeps this admission's count outstanding until it settles,
        // so the wrapper cannot idle out from under it.
        if (!preflightAccepted && isCompactionInProgressError(error)) {
          this.parkDuringCompaction({
            message: promptMessage,
            images: promptImages,
            streamingBehavior,
            settle: finishPrompt,
          });
          parked = true;
          acceptPreflight();
          // The refusal can land after that compaction's end already flushed.
          if (!this.inner.isCompacting) this.flushParkedPrompts();
          return;
        }
        rejectPreflight(error);
        finishPrompt();
        invalidateSessionListCache();
        // A preflight rejection is returned by the POST itself. Only an
        // unexpected failure after acceptance needs the asynchronous event.
        if (preflightAccepted) {
          this.emitPiWeb({
            type: "prompt_error",
            errorMessage: error instanceof Error ? error.message : String(error),
          });
          if (!streamingBehavior && !released) this.emit(this.promptDoneEvent());
        }
      }).catch((error) => {
        console.error(
          "[pi-web] prompt completion handler failed:",
          error instanceof Error ? error.message : error,
        );
      });

      await preflight;
      return parked ? { queued: true } : null;
    } finally {
      releaseAdmission();
    }
  }

  /** `get_state`: the session's state for the page. */
  private async runGetState(): Promise<unknown> {
    const model = this.inner.model;
    // pi projects and estimates the whole branch for it (4 ms at 20k entries, 19 ms at 60k), and
    // this read runs on every poll and after every model step. It reads only the entries, the leaf
    // and the model whose limits apply (pi's `_limitsModel()`: the routed one, else `model`).
    const limitsModel = this.inner.routedModel?.model ?? model;
    const contextUsage = memoBySessionState(
      this.inner.sessionManager,
      contextUsageBySession,
      [limitsModel, limitsModel?.contextWindow],
      () => this.inner.getContextUsage(),
    );
    return {
      sessionId: this.inner.sessionId,
      sessionFile: this.inner.sessionFile ?? "",
      isStreaming: this.inner.isStreaming,
      isPromptRunning: this.pendingPromptCount > 0,
      isBashRunning: this.shellRunning,
      isCompacting: this.inner.isCompacting,
      autoCompactionEnabled: this.inner.autoCompactionEnabled,
      autoRetryEnabled: this.inner.autoRetryEnabled,
      model: model ? { id: model.id, provider: model.provider } : undefined,
      messageCount: 0,
      pendingMessageCount: this.inner.pendingMessageCount,
      queuedMessages: this.mergedQueuedMessages(),
      contextUsage: contextUsage
        ? { percent: contextUsage.percent, contextWindow: contextUsage.contextWindow, tokens: contextUsage.tokens }
        : null,
      // Computed from the live entries on every read, like `GET /api/sessions/[id]`
      // does for a snapshot: the SDK's stats carry no active time, and a panel that
      // kept a snapshot while messages streamed in showed the pre-gap value for the
      // rest of the run, however long it lasted (#1334).
      totalActiveMs: computeLiveSessionTotalActiveMs(this.inner.sessionManager),
      // An exact prompt is projected onto each run by the inline extension. Every other
      // session reports `agent.state.systemPrompt`, which replays the transcript: that is
      // what the model actually saw, including sections a `before_agent_start` handler
      // changed for the run. It stays empty until the first run persists a system message,
      // so a session that has not sent anything yet falls back to the session getter, which
      // renders the prompt from the current options. The getter alone would drop those
      // per-run changes again once the run ends.
      systemPrompt: this.exactSystemPrompt?.() ?? (this.inner.agent.state?.systemPrompt || this.inner.systemPrompt || ""),
      thinkingLevel: this.inner.agent.state?.thinkingLevel ?? "off",
      extensionStatuses: this.ui.getExtensionStatuses(),
      extensionWidgets: this.ui.getExtensionWidgets(),
      extensionFooter: this.ui.getExtensionFooter(),
      extensionHeader: this.ui.getExtensionHeader(),
      editorSuggestion: this.ui.getEditorSuggestion(),
    };
  }

  /** `fork` (a user message's New session): copies the branch up to that message into a new session. */
  private async runFork(command: Record<string, unknown>): Promise<unknown> {
    if (this.shellRunning) {
      throw refusal("Cannot fork while a shell command is running", 409);
    }
    this.refuseForkOfSideChat();
    const entryId = command.entryId as string;
    // pi's fork asks `session_before_fork` handlers first: one may cancel it, or
    // ask (a dialog in the page) whether to restore the code to that point. Not
    // under the copy's lock below: a dialog waits on the user, and Stop or a steer
    // for a running source must still go through meanwhile.
    if (this.inner.sessionManager.getEntry(entryId) && await this.forkCancelledByExtension(entryId, "before")) {
      return { cancelled: true };
    }
    if (this.shellRunning) {
      throw refusal("Cannot fork while a shell command is running", 409);
    }
    // Forking copies finished entries from disk into a new file and never
    // touches this AgentSession, so a running source keeps its run. Only an
    // idle source is shut down, because the browser moves to the child.
    const keepSource = this.isSessionRunningForReplacement();
    return this.withSessionReplacement("fork", async () => {
      const sessionManager = this.inner.sessionManager;
      const currentSessionFile = this.inner.sessionFile;

      if (!sessionManager.isPersisted()) return { cancelled: true };
      if (!currentSessionFile) throw new Error("Persisted session is missing a session file");

      const entry = sessionManager.getEntry(entryId);
      if (!entry) throw refusal("Invalid entry ID for forking", 400);

      const { newSessionId } = this.copyBranch(currentSessionFile, entry.parentId);
      if (!keepSource) await this.shutdownAfterSessionReplacement("fork");
      return { cancelled: false, newSessionId };
    });
  }

  /** Copies the branch up to `leafId` into a new session file; null: an empty session linked to this one. */
  private copyBranch(currentSessionFile: string, leafId: string | null): { newSessionId: string; newSessionFile: string } {
    // Beside the source, as the sidebar's Fork (`lib/session-fork.ts`).
    const sessionDir = dirname(currentSessionFile);
    let newSessionFile: string;
    let forkedManager: SessionManager;

    if (!leafId) {
      forkedManager = SessionManager.create(this.inner.sessionManager.getCwd(), sessionDir, {
        parentSession: currentSessionFile,
      });
      newSessionFile = forkedManager.getSessionFile() as string;
    } else {
      if (!existsSync(currentSessionFile)) throw refusal(UNSAVED_SESSION_FORK_ERROR, 409);
      forkedManager = SessionManager.open(currentSessionFile, sessionDir);
      const forkedPath = forkedManager.createBranchedSession(leafId);
      if (!forkedPath) throw new Error("Failed to create forked session");
      newSessionFile = forkedPath;
    }

    if (!existsSync(newSessionFile) && !writeUnflushedSession(forkedManager, newSessionFile)) {
      throw new Error("Forked session is missing a session header");
    }

    const newSessionId = forkedManager.getSessionId();
    cacheSessionPath(newSessionId, newSessionFile);
    invalidateSessionListCache();
    return { newSessionId, newSessionFile };
  }

  /** `fork_branch`: copies the branch up to an entry into a new session, leaving this one as it is. */
  private async runForkBranch(command: Record<string, unknown>): Promise<unknown> {
    if (this.shellRunning) {
      throw refusal("Cannot fork while a shell command is running", 409);
    }
    this.refuseForkOfSideChat();
    const entryId = command.entryId as string;
    const sessionManager = this.inner.sessionManager;
    const currentSessionFile = this.inner.sessionFile;
    if (!sessionManager.isPersisted()) return { cancelled: true };
    if (!currentSessionFile) throw new Error("Persisted session is missing a session file");
    if (!sessionManager.getEntry(entryId)) throw refusal("Invalid entry ID for forking", 400);
    if (!existsSync(currentSessionFile)) throw refusal(UNSAVED_SESSION_FORK_ERROR, 409);

    const sessionDir = dirname(currentSessionFile);
    const sourceManager = SessionManager.open(currentSessionFile, sessionDir);
    const forkedPath = sourceManager.createBranchedSession(entryId);
    if (!forkedPath) throw new Error("Failed to create forked session");

    // The manager that wrote the copy is on it now; opening the file again would parse all of it for the id.
    const newSessionId = sourceManager.getSessionId();
    cacheSessionPath(newSessionId, forkedPath);
    invalidateSessionListCache();
    return { cancelled: false, newSessionId };
  }

  /** `clone` (`/clone`): copies the current branch into a new session and leaves this one. */
  private async runClone(command: Record<string, unknown>): Promise<unknown> {
    if (this.isSessionRunningForReplacement()) {
      throw refusal("Cannot clone while the session is running", 409);
    }
    this.refuseForkOfSideChat();
    const sessionManager = this.inner.sessionManager;
    const currentSessionFile = this.inner.sessionFile;
    const leafId = typeof command.leafId === "string" ? command.leafId : sessionManager.getLeafId();
    const branchHasAssistant = leafId && sessionManager.getBranch(leafId).some(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    );

    if (!sessionManager.isPersisted() || !leafId || !branchHasAssistant) return { cancelled: true };
    if (!currentSessionFile || !existsSync(currentSessionFile)) return { cancelled: true };

    // pi's /clone asks the fork's handlers too, at the leaf (`position: "at"`), and
    // likewise outside the copy's lock. `byExtension` tells the composer this refusal
    // from the one above, which it reports as an empty or unsaved session.
    if (await this.forkCancelledByExtension(leafId, "at")) return { cancelled: true, byExtension: true };
    if (this.isSessionRunningForReplacement()) {
      throw refusal("Cannot clone while the session is running", 409);
    }

    return this.withSessionReplacement("clone", async () => {
      const sessionDir = dirname(currentSessionFile);
      const sourceManager = SessionManager.open(currentSessionFile, sessionDir);
      const clonedPath = sourceManager.createBranchedSession(leafId);
      if (!clonedPath || !existsSync(clonedPath)) throw new Error("Failed to clone current session branch");

      // As fork_branch: the manager that wrote the copy knows its id.
      const newSessionId = sourceManager.getSessionId();
      cacheSessionPath(newSessionId, clonedPath);
      invalidateSessionListCache();
      await this.shutdownAfterSessionReplacement("clone");
      return { cancelled: false, newSessionId };
    });
  }

  /** `reload` (`/reload`): reloads the session's resources and extensions. */
  private async runReload(): Promise<unknown> {
    // A reload invalidates the extension ctx the running turn still holds,
    // and the turn dies at its next extension hook (#1172). pi refuses too.
    if (this.isSessionRunningForReplacement()) {
      throw refusal("Wait for the current response to finish before reloading.", 409);
    }
    this.ui.renewExtensionUiStop();
    const activeToolNames = this.inner.getActiveToolNames();
    await this.waitForExtensionsBound();
    this.ui.resetExtensionStatusesForReload();
    this.ui.resetExtensionWidgetsForReload();
    this.ui.resetExtensionFrames();
    this.syncProjectTrust();
    await this.inner.reload();
    this.reportReloadIssues();
    // pi rebuilds from the tools active before, then extensions adjust them as they start
    // again; carry that result so a tool one switched off during reload stays off.
    this.setActiveToolSelection(activeToolNames);
    this.ui.rememberCwdWebCards();
    if (typeof this.inner.bindExtensions !== "function") {
      this.inner.extensionRunner.setUIContext?.(this.ui.createExtensionUiContext(), EXTENSION_MODE);
    }
    invalidateModelsCache();
    // /reload is how an edited extension is picked up; the provider lists' runtime follows.
    invalidateModelRuntimeWithExtensions();
    return { success: true };
  }

  /** `bash` (a `!` command): runs it beside a run as pi's TUI does, holding its result until the run ends. */
  private async runBash(command: Record<string, unknown>): Promise<unknown> {
    // Beside a run it may go, as in pi's TUI: pi holds its result until the run
    // ends (recordBashResult), so a tool call never loses its result's place.
    // A prompt on its way to a run (arrived, admitted, not streaming yet), or a
    // compaction, still refuses it.
    if ((this.pendingPromptCount + this.arrivingPromptCount > 0 && !this.inner.isStreaming) || this.inner.isCompacting || this.shellRunning) {
      throw refusal("Cannot run a shell command while the session is busy", 409);
    }
    const bashCommand = command.command as string;
    const excludeFromContext = command.excludeFromContext === true;
    // pi counts a command as running only once executeBash starts; the hook comes first.
    this.userBashPending = true;
    const liveOutput = this.createBashOutputSnapshots(bashCommand);
    try {
      // pi's TUI and RPC mode ask `user_bash` handlers first: one may run the
      // command itself (a sandbox, a remote host) or hand over how to. A handler
      // that throws has been reported by the runner and runs nothing, as there.
      const hooked = await this.inner.extensionRunner.emitUserBash?.({
        type: "user_bash",
        command: bashCommand,
        excludeFromContext,
        cwd: this.inner.sessionManager.getCwd(),
      }).catch((error: unknown) => {
        // The runner's extension_error is the notice, as pi's TUI shows it once.
        throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: EXTENSION_REPORTED_CODE });
      });
      let result;
      if (hooked?.result) {
        this.inner.recordBashResult?.(bashCommand, hooked.result, { excludeFromContext });
        result = hooked.result;
      } else {
        result = await this.inner.executeBash(bashCommand, liveOutput.onChunk, {
          excludeFromContext,
          // An extension's operations get what pi gives them: no `env` (its
          // executor's own, a sandbox's). Wrapping them would hand the host's
          // environment and agent bin directory into that sandbox.
          operations: hooked?.operations ?? createProjectCommandBashOperations({
            shellPath: this.inner.settingsManager.getShellPath(),
          }),
        });
      }
      if (result.fullOutputPath) this.bashOutputPaths.add(result.fullOutputPath);
      this.persistBashOnlySession();
      return result;
    } finally {
      this.userBashPending = false;
      liveOutput.stop();
      // A run that ended while the command went on reports its end now (isRunning() held it).
      this.notifyAgentRunCompleteIfIdle();
      this.resetIdleTimer();
      invalidateSessionListCache();
    }
  }

  /**
   * Once, as closing starts and before extensions hear session_shutdown: the
   * MCP host's own handler runs after every other extension's, and one that
   * never returns would leave its records behind (lib/mcp-host.ts).
   */
  private disposeMcpHost(): void {
    if (this.mcpHostDisposed) return;
    this.mcpHostDisposed = true;
    try {
      this.mcpHost?.dispose();
    } catch (error) {
      console.error("[pi-web] MCP host dispose failed:", error instanceof Error ? error.message : error);
    }
  }

  destroy(): void {
    if (!this._alive) return;
    this._alive = false;
    this.closingAt ??= Date.now();
    this.disposeMcpHost();
    // Tell attached SSE listeners to drop this instance so the browser
    // EventSource errors and reconnects instead of staying OPEN on a dead wrapper.
    if (!this.extensionShutdownRequested) this.emitPiWeb({ type: "session_shutdown" });
    if (this.idleTimer) clearTimeout(this.idleTimer);
    for (const timer of this.awaitingInputPushes.values()) if (timer) clearTimeout(timer);
    this.awaitingInputPushes.clear();
    this.idleDeadlineAt = null;
    if (this.inner.isBashRunning) this.inner.abortBash();
    this.unsubscribe?.();
    this.ui.cancelExtensionUi();
    this.ui.pendingUiResponses.clear();
    this.ui.pendingUiRequests.clear();
    this.activeToolEvents.clear();
    this.nestedToolCalls.clear();
    this.completedToolEvents.clear();
    this.pendingParallelToolCalls.clear();
    this.ui.clearExtensionWidgets(false);
    this.ui.disposeExtensionFrames();

    const finishDispose = () => {
      try {
        this.inner.dispose();
      } finally {
        this.onDestroyCallback?.();
        // Here rather than in the registry's onDestroy callback, which a replacement swaps out.
        recordSessionClosed(this);
        if (this.extensionShutdownRequested) {
          invalidateSessionPathCache(this.sessionId);
          if (this.sessionFile) invalidateSessionManagerCache(this.sessionFile);
          invalidateSessionListCache();
          this.extensionShutdownComplete = true;
          this.emitPiWeb({ type: "session_ended", sessionId: this.sessionId });
        }
        this.resolveDisposed();
      }
    };

    // Always emit session_shutdown before dispose, even when callers skip
    // shutdown() (process exit, direct destroy). Await when possible so
    // extension MCP children can reap before the runner is invalidated.
    if (this.sessionShutdownEmitted) {
      finishDispose();
      return;
    }

    this.sessionShutdownEmitted = true;
    const emit = this.inner.extensionRunner?.emit;
    if (typeof emit !== "function") {
      finishDispose();
      return;
    }

    void this.emitSessionShutdown(emit)
      .catch((error) => {
        console.error(
          "[pi-web] session_shutdown before dispose failed:",
          error instanceof Error ? error.message : error,
        );
      })
      .finally(finishDispose);
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    if (!this._alive) return;
    // Closing starts before the first await, so a request that arrives while
    // extensions shut down starts a fresh wrapper instead of prompting this one.
    this.closing = true;
    this.closingAt ??= Date.now();

    this.shutdownPromise = (async () => {
      try {
        try {
          // A session_start handler waiting on a dialog would hold the binding as long as nobody
          // answers it, and idle cleanup runs when nobody is there (#1678): it gets the cancelled
          // answer destroy() gives. Whatever else holds the binding gets the hooks' deadline.
          if (this.extensionBindingPromise && !this.extensionsBound) {
            this.ui.cancelExtensionUi();
            if (await this.raceShutdownDeadline(this.waitForExtensionsBound()) === "timeout") {
              console.warn(
                `[pi-web] extensions did not finish session_start for session ${this.sessionId} within ${SESSION_SHUTDOWN_DEADLINE_MS} ms; shutting it down anyway`,
              );
            }
          }
        } catch (error) {
          console.error(
            "[pi-web] extension binding failed before session shutdown:",
            error instanceof Error ? error.message : error,
          );
        }
        // After binding, so the host's session_start has run and finds nothing to record later.
        this.disposeMcpHost();
        if (!this.sessionShutdownEmitted) {
          this.sessionShutdownEmitted = true;
          const emit = this.inner.extensionRunner?.emit;
          if (typeof emit === "function") await this.emitSessionShutdown(emit);
        }
      } finally {
        this.destroy();
      }
    })();
    return this.shutdownPromise;
  }

  /**
   * Gives extensions at most SESSION_SHUTDOWN_DEADLINE_MS to handle
   * session_shutdown, then returns so the SDK session is disposed and
   * unregistered anyway. Closing an MCP connection has no upper bound: it waits
   * for a token refresh in flight and for a stdio child whose daemonized
   * grandchild may never close stdout.
   */
  private async emitSessionShutdown(
    emit: NonNullable<AgentSessionLike["extensionRunner"]["emit"]>,
  ): Promise<void> {
    // A synchronous throw becomes a rejection, and a rejection that arrives
    // after the deadline is still handled by the race.
    const handled = (async () => {
      await emit.call(this.inner.extensionRunner, { type: "session_shutdown", reason: "quit" });
    })();
    if (await this.raceShutdownDeadline(handled) === "timeout") {
      console.warn(
        `[pi-web] extensions did not finish session_shutdown for session ${this.sessionId} within ${SESSION_SHUTDOWN_DEADLINE_MS} ms; disposing it anyway`,
      );
    }
  }

  /** `work`, or "timeout" once SESSION_SHUTDOWN_DEADLINE_MS has passed; a later rejection of `work` stays handled. */
  private async raceShutdownDeadline(work: Promise<unknown>): Promise<"done" | "timeout"> {
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"timeout">((resolve) => {
      deadlineTimer = setTimeout(() => resolve("timeout"), SESSION_SHUTDOWN_DEADLINE_MS);
      // A quitting process must not wait for an extension's cleanup.
      deadlineTimer.unref?.();
    });
    try {
      return await Promise.race([work.then(() => "done" as const), deadline]);
    } finally {
      clearTimeout(deadlineTimer);
    }
  }

  /**
   * `ctx.newSession()` of an extension command, as pi's runtime does it (`AgentSessionRuntime.newSession`):
   * `session_before_switch` (reason "new") may cancel; the new session is created beside this one,
   * linked to `parentSession`, started, set up, and handed to `withSession`. It is a session of its
   * own with its own wrapper and id, never this wrapper's AgentSession swapped in place
   * (docs/agents/sessions.md): the page follows it through `session_replaced`, as it follows a fork,
   * and this session closes once the command that replaced it has ended.
   */
  private async runExtensionNewSession(options?: NewSessionOptionsLike): Promise<{ cancelled: boolean }> {
    // Every refusal is `{ cancelled: true }`, all the extension API can say (#2155): a side chat or a
    // subagent (no `startNewSession`), a closing wrapper, another replacement under way, or a source
    // still streaming, compacting or running a `!` command.
    if (!this.canReplaceFromExtension()) return { cancelled: true };
    const runner = this.inner.extensionRunner;
    if (runner.hasHandlers?.("session_before_switch")) {
      const result = await runner.emit?.({ type: "session_before_switch", reason: "new" }) as { cancel?: boolean } | undefined;
      // A handler's cancel: nothing is written.
      if (result?.cancel === true) return { cancelled: true };
    }
    // A handler may have waited on a dialog meanwhile.
    if (!this.canReplaceFromExtension()) return { cancelled: true };
    const sessionManager = this.inner.sessionManager;
    const currentSessionFile = this.inner.sessionFile;
    if (!sessionManager.isPersisted() || !currentSessionFile) return { cancelled: true };

    // The model, level and tools this session runs on, as a recreated session keeps them.
    const { model, thinkingLevel } = this.startupModel();
    const toolNames = readSessionToolSelection(sessionManager.getEntries());
    return this.replaceFromExtension("new", options, {
      ...(toolNames !== undefined ? { toolNames } : {}),
      ...(model ? { initialModel: { provider: model.provider, modelId: model.id } } : {}),
      allowInitialModelFallback: true,
      ...(thinkingLevel && isThinkingLevel(thinkingLevel) ? { thinkingLevel } : {}),
    }, () => {
      // Beside the source, as a fork, and written now: pi would wait for a message, and the
      // page and the registry open a session by its file.
      // Linked to its source like a fork: the caller's parentSession, else the source itself.
      const newManager = SessionManager.create(sessionManager.getCwd(), dirname(currentSessionFile), {
        parentSession: options?.parentSession || currentSessionFile,
      });
      const newSessionFile = newManager.getSessionFile() as string;
      if (!writeUnflushedSession(newManager, newSessionFile)) throw new Error("New session is missing a session header");
      const newSessionId = newManager.getSessionId();
      cacheSessionPath(newSessionId, newSessionFile);
      invalidateSessionListCache();
      return { newSessionId, newSessionFile };
    });
  }

  /**
   * `ctx.fork()` of an extension command, as pi's runtime does it (`AgentSessionRuntime.fork`): a copy
   * of the branch before a user message, whose text the page's composer then holds, or with
   * `position: "at"` up to and including an entry. Refused, followed and closed as `ctx.newSession()`.
   */
  private async runExtensionFork(entryId: string, options?: ForkOptionsLike): Promise<{ cancelled: boolean }> {
    if (!this.canReplaceFromExtension()) return { cancelled: true };
    const position = options?.position ?? "before";
    if (await this.forkCancelledByExtension(entryId, position)) return { cancelled: true };
    if (!this.canReplaceFromExtension()) return { cancelled: true };
    const sessionManager = this.inner.sessionManager;
    const currentSessionFile = this.inner.sessionFile;
    if (!sessionManager.isPersisted() || !currentSessionFile) return { cancelled: true };
    const entry = sessionManager.getEntry(entryId);
    const message = entry?.type === "message" && entry.message.role === "user" ? entry.message : undefined;
    if (!entry || (position === "before" && !message)) throw new Error("Invalid entry ID for forking");
    const leafId = position === "at" ? entry.id : entry.parentId;
    const editorText = position === "before" && message ? userMessageText(message.content) : undefined;
    // Started from its file alone, as the page opens a fork: the copied branch says its model, level and tools.
    return this.replaceFromExtension("fork", options, {}, () => this.copyBranch(currentSessionFile, leafId), editorText);
  }

  /**
   * `ctx.switchSession()` of an extension command, as pi's runtime does it
   * (`AgentSessionRuntime.switchSession`): `session_before_switch` (reason "resume") may cancel;
   * only a session file Pi Web itself lists can be opened; the page follows through
   * `session_replaced` (`keepSource: true`), `withSession` runs on the opened session, and this
   * session stays alive (so a command's panel card stays open until the user returns to it).
   */
  private async runExtensionSwitchSession(
    sessionPath: string,
    options?: SwitchSessionOptionsLike,
  ): Promise<{ cancelled: boolean }> {
    if (!this.canSwitchFromExtension()) return { cancelled: true };
    const runner = this.inner.extensionRunner;
    if (runner.hasHandlers?.("session_before_switch")) {
      const result = await runner.emit?.({
        type: "session_before_switch",
        reason: "resume",
        targetSessionFile: sessionPath,
      }) as { cancel?: boolean } | undefined;
      if (result?.cancel === true) return { cancelled: true };
    }
    // A handler may have waited on a dialog meanwhile.
    if (!this.canSwitchFromExtension()) return { cancelled: true };
    const target = await resolveListedSessionByPath(sessionPath);
    if (!target) throw refusal("Session file is not listed", 404);
    if (!this.canSwitchFromExtension()) return { cancelled: true };
    const startNewSession = this.startNewSession;
    if (!startNewSession) return { cancelled: true };
    this.switchingSession = true;
    try {
      const next = target.sessionId === this.sessionId
        ? this
        : await startNewSession(target.sessionId, target.sessionFile, {});
      await next.waitUntilReady();
      // Before withSession: what it starts there streams to a page already on it.
      // Unlike newSession/fork, this session stays alive (no `replacedBy`, no shutdown).
      this.emitPiWeb({
        type: "session_replaced",
        sessionId: this.sessionId,
        newSessionId: target.sessionId,
        keepSource: true,
      });
      if (options?.withSession) {
        const createContext = (next.inner as { createReplacedSessionContext?: () => unknown }).createReplacedSessionContext;
        if (typeof createContext !== "function") throw new Error("The switched session cannot give extensions its context");
        await options.withSession(createContext.call(next.inner));
      }
      return { cancelled: false };
    } finally {
      this.switchingSession = false;
    }
  }

  /** Whether an extension command may switch the page to another session from this one. */
  private canSwitchFromExtension(): boolean {
    return Boolean(this.startNewSession) && !this.sideChat && this._alive && !this.closing
      && this.sessionReplacement === null && !this.switchingSession;
  }

  /** Whether an extension command may replace this session now; a refusal is all it is told. */
  private canReplaceFromExtension(): boolean {
    return this.canSwitchFromExtension()
      && !this.shellRunning && !this.inner.isStreaming && !this.inner.isCompacting;
  }

  /** The shared half of `ctx.newSession()` and `ctx.fork()`: starts the file `create` wrote and moves the page to it. */
  private async replaceFromExtension(
    replacement: "new" | "fork",
    options: NewSessionOptionsLike | undefined,
    startOptions: RpcSessionStartOptions,
    create: () => { newSessionId: string; newSessionFile: string },
    editorText?: string,
  ): Promise<{ cancelled: boolean }> {
    const startNewSession = this.startNewSession;
    if (!startNewSession) return { cancelled: true };
    this.sessionReplacement = replacement;
    let replaced = false;
    try {
      const { newSessionId, newSessionFile } = create();
      const next = await startNewSession(newSessionId, newSessionFile, startOptions);
      await next.waitUntilReady();
      if (options?.setup) {
        await options.setup(next.inner.sessionManager);
        next.inner.refreshContext?.();
      }
      replaced = true;
      this.replacedBy = newSessionId;
      invalidateSessionListCache();
      // Before withSession: what it starts there (a kickoff prompt) streams to a page already on it.
      this.emitPiWeb({ type: "session_replaced", sessionId: this.sessionId, newSessionId, ...(editorText !== undefined ? { editorText } : {}) });
      void this.shutdownAfterReplacingCommand(replacement);
      if (options?.withSession) {
        const createContext = (next.inner as { createReplacedSessionContext?: () => unknown }).createReplacedSessionContext;
        if (typeof createContext !== "function") throw new Error("The new session cannot give extensions its context");
        await options.withSession(createContext.call(next.inner));
      }
      return { cancelled: false };
    } finally {
      if (!replaced && this._alive) this.sessionReplacement = null;
    }
  }

  /** The source of `ctx.newSession()` or `ctx.fork()`: closed once the command (the prompt that runs it) has ended. */
  private async shutdownAfterReplacingCommand(replacement: "new" | "fork"): Promise<void> {
    while (this._alive && (this.isSessionRunningForReplacement() || this.activeMutatingCommands > 0)) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, REPLACED_SOURCE_POLL_MS);
        timer.unref?.();
      });
    }
    if (this._alive) await this.shutdownAfterSessionReplacement(replacement);
  }

  private createExtensionCommandContextActions(): ExtensionCommandContextActionsLike {
    return {
      waitForIdle: async () => {
        const agent = this.inner.agent as { waitForIdle?: () => Promise<void> };
        await agent.waitForIdle?.();
      },
      newSession: (options) => this.runExtensionNewSession(options),
      fork: (entryId, options) => this.runExtensionFork(entryId, options),
      // Every option goes through, as pi's TUI and RPC modes pass them.
      navigateTree: (targetId, options) =>
        this.navigateTreeKeepingToolSelection(targetId, {
          summarize: options?.summarize,
          customInstructions: options?.customInstructions,
          replaceInstructions: options?.replaceInstructions,
          label: options?.label,
        }),
      switchSession: (sessionPath, options) => this.runExtensionSwitchSession(sessionPath, options),
      reload: async () => {
        // As pi's TUI: a command runs inside its own prompt, so the pending
        // prompt does not count; only a streaming or compacting turn does.
        const busy = this.inner.isStreaming
          ? "Wait for the current response to finish before reloading."
          : this.inner.isCompacting
            ? "Wait for compaction to finish before reloading."
            : null;
        if (busy) {
          this.emitPiWeb({
            type: "extension_ui_request",
            id: randomUUID(),
            method: "notify",
            notifyType: "warning",
            message: busy,
          });
          return;
        }
        this.ui.resetExtensionStatusesForReload();
        this.ui.resetExtensionWidgetsForReload();
        this.ui.resetExtensionFrames();
        this.syncProjectTrust();
        await this.inner.reload({
          beforeSessionStart: () => {
            this.inner.extensionRunner.setUIContext?.(this.ui.createExtensionUiContext(), EXTENSION_MODE);
          },
        });
        this.reportReloadIssues();
        this.ui.rememberCwdWebCards();
        // As the `reload` command: the provider lists' runtime follows.
        invalidateModelRuntimeWithExtensions();
      },
    };
  }

  /** A startup issue found once the wrapper exists (the model it could not restore); none for a subagent or side chat. */
  addStartupIssue(issue: StartupIssue): void {
    if (this.startupNotices) this.notifyIssue(issue);
  }

  /** pi's warning that a Claude subscription is billed as extra usage, once the session is on an Anthropic model. */
  async warnAnthropicExtraUsage(): Promise<void> {
    if (!this.startupNotices) return;
    const issue = await anthropicExtraUsageIssue({
      provider: this.inner.model?.provider,
      modelRuntime: this.inner.modelRuntime as ModelRuntime,
      settingsManager: this.inner.settingsManager as SettingsManager,
    });
    if (issue) this.notifyIssue(issue);
  }

  /** Tells the streams open now; a session's own wrapper keeps the notice for the ones opened later. */
  private notifyIssue(issue: StartupIssue): void {
    const notice: ExtensionUiRequest = {
      type: "extension_ui_request",
      id: randomUUID(),
      method: "notify",
      notifyType: issue.type,
      message: issue.message,
    };
    if (this.startupNotices && this.startupNotices.length < STARTUP_NOTICE_LIMIT) this.startupNotices.push(notice);
    this.emitPiWeb(notice);
  }

  /**
   * pi's TUI lists `[Prompt conflicts]` and `[Extension issues]` again after `/reload`: an edited
   * template or extension that broke says so to every stream on the session, and they replace the
   * startup notices later streams get.
   */
  private reportReloadIssues(): void {
    let issues: StartupIssue[];
    try {
      issues = collectStartupIssues({
        extensions: this.inner.resourceLoader?.getExtensions?.(),
        prompts: this.inner.resourceLoader?.getPrompts?.(),
      });
    } catch {
      return; // The reload itself went through; its report is best effort.
    }
    for (const issue of issues) console.warn(`[pi-web] session ${this.sessionId} reload: ${issue.message}`);
    if (this.startupNotices) this.startupNotices.length = 0;
    for (const issue of limitStartupNotices(issues)) this.notifyIssue(issue);
  }

  /**
   * As AgentSessionRuntime.emitBeforeFork(): only when a handler listens, and true on `{ cancel: true }`.
   * A Stop while it runs counts as a cancel: it closes the handler's dialog, which pi's TUI answers
   * with `undefined` and a guard reads as no.
   */
  private async forkCancelledByExtension(entryId: string, position: "before" | "at"): Promise<boolean> {
    const stopSignal = this.ui.renewExtensionUiStop();
    // Bound first, as pi forks only a bound session: before that a handler sees no UI
    // (`ctx.hasUI` false) and takes its non-interactive branch. A binding that failed
    // leaves no handler to ask; the copy goes on.
    try {
      await this.waitForExtensionsBound();
    } catch {
      return false;
    }
    const runner = this.inner.extensionRunner;
    if (!runner.emit || !runner.hasHandlers?.("session_before_fork")) return false;
    const result = await runner.emit({ type: "session_before_fork", entryId, position });
    return (result as { cancel?: unknown } | undefined)?.cancel === true || stopSignal.aborted;
  }

  private syncProjectTrust(): void {
    const status = getProjectTrustStatus(this.cwd, getAgentDir());
    this.inner.settingsManager.setProjectTrusted(status.trusted);
  }
}
