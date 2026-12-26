import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  getAgentDir,
  initTheme,
  SessionManager,
  SettingsManager,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { AgentSessionLike } from "./pi-types";
import {
  subagentNotificationText,
  subagentToolDetails,
  type ResumeSubagentRequest,
  type StartSubagentRequest,
  type SubagentExecution,
  type SubagentExtensionRuntime,
} from "./subagent-extension";
import {
  readSubagentRun,
  resolveSubagentProfile,
  SUBAGENT_META_TYPE,
  SUBAGENT_STATUS_TYPE,
  SUBAGENT_RESULT_TYPE,
  selectSubagentExtensionTools,
  settleOrphanedSubagentStatus,
  configuredPackageRoots,
  subagentExtensionLoaderOptions,
  subagentToolOptions,
  withSubagentExtensionTools,
  type SubagentMetadata,
  type SubagentResultMetadata,
  type SubagentRunInfo,
} from "./subagents";
import type { DebugParentNotification, DebugSubagentRun } from "./debug-types";
import { buildSubagentPromptPlan, serializeParentContext, subagentPromptLoaderOptions } from "./subagent-prompt";
import { createSubagentSkillsBinding } from "./subagent-skills";
import { appendSubagentInputFiles, loadSubagentInputFiles, subagentInputLimits } from "./subagent-input";
import { getProjectTrustStatus } from "./project-trust";
import { createSubagentCodemodeExtension, createSubagentMcpExtensions } from "./builtin-extensions";
import {
  createProjectCommandShellExtensions,
  isProjectCommandExtensionPath,
  preferUserProjectCommandExtensions,
} from "./project-command-env";
import type { McpHost } from "./mcp-host";
import { createSubagentMcpPolicyExtension, isReadOnlySelection, isWriteCapableTool } from "./mcp-read-only-policy";
import { readSessionToolSelection } from "./session-tool-selection";
import { resolveShellTools } from "./powershell-settings";
import { isBuiltInSubagentsEnabled, readSubagentSettings } from "./subagent-settings";
import { SubagentQueue } from "./subagent-queue";
import { addWorktree, isWorktreeRoot, removeWorktree } from "./worktree";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeUnflushedSession } from "./session-file-write";
import { isThinkingLevel } from "./thinking-levels";
import {
  buildSubagentProgress,
  type SubagentActiveToolExecution,
  type SubagentProgress,
} from "./subagent-progress";
import { refusal } from "./errors";

interface HostSession {
  readonly inner: AgentSessionLike;
  readonly sessionFile: string;
  readonly cwd: string;
  isAlive(): boolean;
  isRunning(): boolean;
  /** Top-level tool calls still executing, read-only for progress (`AgentSessionWrapper`). */
  getActiveToolExecutions?(): readonly SubagentActiveToolExecution[];
  waitUntilReady(): Promise<void>;
  waitForCompactionContinuation?(): Promise<void> | undefined;
  /**
   * Connect the session's MCP servers before a run prompts the SDK session directly, past the
   * wrapper's `send()`; false when Stop or `signal` ended the wait and the run must not start.
   */
  prepareMcpForRun?(signal: AbortSignal): Promise<boolean>;
}

export interface SubagentRuntimeDependencies {
  getSession(sessionId: string): HostSession | undefined;
  registerSession(
    inner: AgentSessionLike,
    options?: { exactSystemPrompt?: () => string; chatOnly?: boolean; mcpHost?: McpHost },
  ): HostSession | void;
  /** `parentModelRuntime`: a child's, so it reopens on the runtime it was spawned on. */
  reopenSession(sessionId: string, sessionFile: string, options?: { parentModelRuntime?: ModelRuntime }): Promise<HostSession>;
  resolveSessionPath(sessionId: string): Promise<string | null>;
  invalidateSessionList(): void;
  isBuiltInSubagentsEnabled?(): boolean;
}

export interface SubagentController {
  readonly extensionRuntime: SubagentExtensionRuntime;
  get(sessionId: string): Promise<SubagentRunInfo | null>;
  steer(sessionId: string, message: string): Promise<void>;
  abort(sessionId: string): Promise<void>;
  /** A turn in a child's own chat ended: settles the run a restart cut off, if that is what the file holds. */
  settleDirectTurn(sessionId: string, aborted: boolean): void;
}

type StoredSubagentExecution = {
  run: SubagentRunInfo;
  completion: Promise<SubagentRunInfo>;
  abortRequested: boolean;
  /** Set once the turn limit ends the run; later steering is refused instead of starting another turn. */
  turnLimitReached?: boolean;
  /**
   * Set once the run has used its turns (`turnCount >= max_turns`): a report steered in from here
   * would buy a turn past the limit, and the limiter could then fail a run that had finished.
   */
  turnsUsed?: boolean;
  cancelQueued?: () => boolean;
  /** Ends the wait for the child's MCP servers before its prompt (`prepareChildMcp()`). */
  mcpWait?: AbortController;
  /**
   * When this run (or resume) entered the run map, for the debug panel: a resumed run keeps the
   * first run's `createdAt`. Absent on a run stored before a hot reload.
   */
  dispatchedAt?: number;
  /** This run's own SessionManager and entry boundary for progress snapshots. */
  manager?: SessionManager;
  /** Entry count at dispatch: progress never mixes a previous run's messages or tools. */
  runStart?: number;
  /** When this run actually became `running` (time spent queued does not count). */
  runStartedAt?: number;
};

/** A run's completion `notifyParent()` is delivering; `since` is absent on one added before a hot reload. */
type ParentNotification = Pick<SubagentRunInfo, "sessionId" | "parentSessionId" | "completedAt"> & { since?: number };

declare global {
  var __piSubagentRuns: Map<string, StoredSubagentExecution> | undefined;
  var __piSubagentQueue: SubagentQueue<SubagentRunInfo> | undefined;
  var __piSubagentConsumedResults: Map<string, string> | undefined;
  var __piSubagentParentNotifications: Set<ParentNotification> | undefined;
}
const SUBAGENT_CONTEXT_LIMIT = 50_000;
const PARENT_IDLE_POLL_MS = 200;

/**
 * A run prompts the SDK session its wrapper held at dispatch. The wrapper is idle while the run
 * waits in the queue, and one closed meanwhile (a project trust rebuild; the idle timer spares a
 * session with a run in the map) has disposed it: pi then persists none of the run's messages and
 * `lastAssistantStop()` reads no error, so a failed request read as completed with no output (#1590).
 */
const CLOSED_BEFORE_RUN = "Subagent session was closed before its run started. Start a new subagent instead.";

const TURN_LIMIT_INSTRUCTION = "You have reached your turn limit. Wrap up immediately and provide your final answer now.";

/**
 * How the last model request ended when `prompt()` resolved anyway: pi records a provider
 * failure, or a request stopped from the child's own chat, on the assistant message.
 */
function lastAssistantStop(sessionManager: { getEntries?: () => unknown }): { aborted?: true; error?: string } | undefined {
  const entries = sessionManager.getEntries?.();
  if (!Array.isArray(entries)) return undefined;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i] as { type?: unknown; message?: { role?: unknown; stopReason?: unknown; errorMessage?: unknown } };
    if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
    if (entry.message.stopReason === "aborted") return { aborted: true };
    if (entry.message.stopReason !== "error") return undefined;
    return { error: typeof entry.message.errorMessage === "string" && entry.message.errorMessage ? entry.message.errorMessage : "Provider returned an error" };
  }
  return undefined;
}

type RunMessage = { role?: unknown; stopReason?: unknown; content?: unknown };

function messageText(message: RunMessage): string {
  if (!Array.isArray(message.content)) return typeof message.content === "string" ? message.content.trim() : "";
  return message.content
    .map((block: { type?: unknown; text?: unknown }) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("").trim();
}

type RunEntry = { type?: unknown; id?: unknown; targetId?: unknown; replacement?: { content?: unknown } | null; message?: RunMessage };

/**
 * A run's report: the text of every assistant message the run appended (entries from `from` on)
 * that ended its turn without tool calls, in order. A steer that reaches the child while it writes
 * its answer starts another turn after it, and that turn's reply (often a short acknowledgement)
 * alone would replace the report (#1726). Messages are read as pi projects them for the model: a
 * `context_edit` with no replacement drops one (pi's own recovery omits a provider error before
 * its retry and a `length`-truncated draft before its compaction retry), and one with a
 * replacement rewrites its content, the latest edit winning. The run's last message counts
 * however it ended, as `getLastAssistantText()` reads it, so a stopped or limited run keeps its
 * partial output. The session's entries are append-only, so compaction during the run keeps
 * earlier answers, and a resumed run never reports an earlier run's text.
 */
function runResultText(sessionManager: { getEntries?: () => unknown }, from: number): string | undefined {
  const entries = sessionManager.getEntries?.();
  if (!Array.isArray(entries)) return undefined;
  const runEntries = (entries as RunEntry[]).slice(from);
  // An edit always follows its target, so the run's own range holds every edit of its messages.
  const edits = new Map<unknown, RunEntry["replacement"]>();
  for (const entry of runEntries) if (entry?.type === "context_edit") edits.set(entry.targetId, entry.replacement);
  const messages = runEntries.flatMap((entry): RunMessage[] => {
    if (entry?.type !== "message" || entry.message?.role !== "assistant") return [];
    if (!edits.has(entry.id)) return [entry.message];
    const replacement = edits.get(entry.id);
    if (!replacement) return [];
    const content = typeof replacement.content === "string" ? [{ type: "text", text: replacement.content }] : replacement.content;
    return [{ ...entry.message, content }];
  });
  let last = messages.length - 1;
  // `getLastAssistantText()` passes over a request stopped before any output.
  while (last >= 0 && messages[last].stopReason === "aborted" && Array.isArray(messages[last].content) &&
    (messages[last].content as unknown[]).length === 0) last -= 1;
  const texts = messages.flatMap((message, index) => {
    const answer = index === last || (message.stopReason !== "error" && message.stopReason !== "aborted" &&
      !(Array.isArray(message.content) && message.content.some((block: { type?: unknown }) => block?.type === "toolCall")));
    const text = answer ? messageText(message) : "";
    return text ? [text] : [];
  });
  return texts.length ? texts.join("\n\n") : undefined;
}

function turnLimitError(turnLimit: number, undelivered: readonly string[]): string {
  const error = `Subagent reached its turn limit (${turnLimit}) without completing the task.`;
  if (undelivered.length === 0) return error;
  return `${error} These queued messages were not delivered:\n${undelivered.map((text) => `- ${text}`).join("\n")}`;
}

type TurnLimitedSession = Awaited<ReturnType<typeof createAgentSessionFromServices>>["session"];

/**
 * Holds a run to the profile's `max_turns` through the SDK's awaited `finishTurn` hook: one
 * wrap-up turn when the SDK would otherwise continue, then `end`. Every run, a `resume`
 * included, counts from zero. Returns undefined with no limit; `restore()` undoes the hooks.
 */
function installTurnLimiter(
  inner: TurnLimitedSession,
  stored: StoredSubagentExecution,
  turnLimit: number | undefined,
): { error(): string | undefined; restore(): void } | undefined {
  if (!turnLimit) return undefined;
  let turnCount = 0;
  let maxTurnsReached = false;
  let undelivered: string[] = [];
  const previousFinishTurn = inner.agent.finishTurn;
  const previousSteeringMode = inner.agent.steeringMode;
  // Finalized events retain the SDK's terminate hint; tool-result messages do not.
  const terminatingTools = new Set<string>();
  const unsubscribeTools = inner.subscribe((event) => {
    if (event.type === "tool_execution_end" && event.result?.terminate === true) {
      terminatingTools.add(event.toolCallId);
    }
  });
  inner.agent.finishTurn = async (turn, signal) => {
    const decision = (await previousFinishTurn?.(turn, signal)) ?? undefined;
    const toolsContinue = turn.toolResults.some((message) => !terminatingTools.has(message.toolCallId));
    terminatingTools.clear();
    turnCount += 1;
    if (turnCount >= turnLimit) stored.turnsUsed = true;
    if (signal?.aborted || decision?.action === "end" ||
      turn.message.stopReason === "error" || turn.message.stopReason === "aborted") return decision;
    const needsAnotherTurn = toolsContinue || decision?.action === "continue" || inner.agent.hasQueuedMessages();
    if (!needsAnotherTurn || turnCount < turnLimit) return decision;
    if (turnCount >= turnLimit + 1) {
      maxTurnsReached = true;
      stored.turnLimitReached = true;
      // AgentSession starts another run for anything still queued, past an `end`
      // decision, so the limit holds only once the queues are empty.
      const { steering, followUp } = inner.clearQueue();
      undelivered = [...undelivered, ...steering, ...followUp];
      return { action: "end" };
    }
    // The awaited SDK boundary delivers the instruction before the wrap-up request.
    // In one-at-a-time mode a steer queued earlier would take the wrap-up turn and
    // leave the instruction for later, so that turn takes everything queued.
    inner.agent.steeringMode = "all";
    await inner.steer(TURN_LIMIT_INSTRUCTION);
    return decision;
  };
  return {
    error: () => (maxTurnsReached ? turnLimitError(turnLimit, undelivered) : undefined),
    restore: () => {
      inner.agent.finishTurn = previousFinishTurn;
      inner.agent.steeringMode = previousSteeringMode;
      unsubscribeTools();
    },
  };
}

/**
 * A child with `mcp: on` connects its servers before its prompt, as a prompt sent to the wrapper
 * does. The parent's Stop and `abort()` end the wait through `stored.mcpWait`, the child's own
 * Stop through the wrapper; either way the run is aborted before it starts.
 */
async function prepareChildMcp(session: HostSession | void, stored: StoredSubagentExecution): Promise<void> {
  if (!session?.prepareMcpForRun) return;
  const controller = new AbortController();
  stored.mcpWait = controller;
  try {
    if (stored.abortRequested) controller.abort();
    if (await session.prepareMcpForRun(controller.signal)) return;
  } finally {
    stored.mcpWait = undefined;
  }
  stored.abortRequested = true;
  throw new Error("Stopped while connecting MCP servers");
}

function getSubagentRuns(): Map<string, StoredSubagentExecution> {
  if (!globalThis.__piSubagentRuns) globalThis.__piSubagentRuns = new Map();
  return globalThis.__piSubagentRuns;
}

/**
 * Take a run out of the run map unless a newer run of that session took its place; true when it
 * was still there. Runs call it from `finally` too: a throw before the result entry is written (a
 * session file append failing) must not leave it there, where it would read as running and keep
 * `hasUnsettledSubagentRun()` true for its parent until the server restarts.
 */
function dropSubagentRun(sessionId: string, stored: StoredSubagentExecution): boolean {
  const runs = getSubagentRuns();
  if (runs.get(sessionId) !== stored) return false;
  runs.delete(sessionId);
  return true;
}

/**
 * Runs whose completion `notifyParent()` is still delivering: the run has left the
 * run map, but the report reaches the parent only at its next turn boundary, or once it is ready
 * and idle. An entry leaves as soon as a parent run has taken the report (steered in) or the turn
 * it starts is under way, since that run then stands for it.
 */
function getParentNotifications(): Set<ParentNotification> {
  globalThis.__piSubagentParentNotifications ??= new Set();
  return globalThis.__piSubagentParentNotifications;
}

/**
 * Runs that can still start a turn in their parent: those in the run map, and notifications
 * not yet delivered whose result the parent has not collected with `get_subagent_result`
 * (`deliverParentNotification()` drops a collected one without a turn).
 */
function unsettledSubagentRuns(): ParentNotification[] {
  const consumed = getConsumedSubagentResults();
  return [
    ...[...getSubagentRuns().values()].map((stored) => stored.run),
    ...[...getParentNotifications()].filter((run) => !run.completedAt || consumed.get(run.sessionId) !== run.completedAt),
  ];
}

/**
 * Whether a subagent run under this session, at any depth, is still unsettled: its end can
 * start a turn there (`notifyParent()`, `triggerTurn`). A run counts from dispatch until its
 * result is written (the run map), then until its parent notification is steered into a running
 * parent or starts a turn there, or the delivery is dropped or fails. A hidden page keeps the session's event stream while this
 * holds (#1283), and a main session's run that ends meanwhile announces no completion: the
 * turn a report starts decides that (#1434).
 */
export function hasUnsettledSubagentRun(sessionId: string): boolean {
  return subagentFamily(sessionId, unsettledSubagentRuns()).size > 1;
}

/** `sessionId` and every session under it, at any depth, by the rows' direct parents. */
function subagentFamily(sessionId: string, runs: readonly Pick<SubagentRunInfo, "sessionId" | "parentSessionId">[]): Set<string> {
  const family = new Set([sessionId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const run of runs) {
      if (!family.has(run.parentSessionId) || family.has(run.sessionId)) continue;
      family.add(run.sessionId);
      grew = true;
    }
  }
  return family;
}

/**
 * The run map and the parent notifications for the debug panel: every row, or with a session id
 * the rows under it at any depth (the family `hasUnsettledSubagentRun()` walks). States, flags and
 * times only, never a task, a result, an error or a path. It reads the tables as they are: nothing
 * is created, cancelled or aborted.
 */
export function subagentDebugSnapshot(sessionId?: string): { runs: DebugSubagentRun[]; notifications: DebugParentNotification[] } {
  const stored = [...(globalThis.__piSubagentRuns?.values() ?? [])];
  const pending = [...(globalThis.__piSubagentParentNotifications ?? [])];
  const family = sessionId === undefined
    ? undefined
    : subagentFamily(sessionId, [...stored.map((entry) => entry.run), ...pending]);
  const under = (row: Pick<SubagentRunInfo, "parentSessionId">) => !family || family.has(row.parentSessionId);
  return {
    runs: stored.filter((entry) => under(entry.run)).map((entry) => ({
      sessionId: entry.run.sessionId,
      parentSessionId: entry.run.parentSessionId,
      status: typeof entry.run.status === "string" ? entry.run.status : "unknown",
      profile: typeof entry.run.profile === "string" && entry.run.profile ? entry.run.profile : null,
      background: entry.run.runInBackground === true,
      resumed: entry.run.resumed === true,
      dispatchedAt: typeof entry.dispatchedAt === "number" ? entry.dispatchedAt : null,
      abortRequested: entry.abortRequested === true,
      mcpWaiting: Boolean(entry.mcpWait),
    })),
    notifications: pending.filter(under).map((row) => ({
      sessionId: row.sessionId,
      parentSessionId: row.parentSessionId,
      since: typeof row.since === "number" ? row.since : null,
    })),
  };
}

/** Every session `hasUnsettledSubagentRun()` holds for: the parents of the unsettled runs. */
export function getSessionIdsWithUnsettledSubagentRuns(): string[] {
  return [...new Set(unsettledSubagentRuns().map((run) => run.parentSessionId))];
}

function getSubagentQueue(): SubagentQueue<SubagentRunInfo> {
  if (!globalThis.__piSubagentQueue) globalThis.__piSubagentQueue = new SubagentQueue();
  return globalThis.__piSubagentQueue;
}

type SubagentRunIdentity = Pick<SubagentRunInfo, "sessionId" | "completedAt">;

/**
 * Runs whose terminal result the parent already collected with `get_subagent_result`,
 * keyed by subagent session ID and holding the collected run's `completedAt`. `resume` reruns
 * the same session ID, so the mark must name the run: a parent that polls *after* a run's
 * notification was delivered leaves a mark nothing consumes, and a bare session ID would let it
 * swallow the next run's notification (#987). `resume` deliberately does not clear the entry:
 * the parent can collect a run and resume it in the same turn while that run's notification is
 * still held, and the mark must keep suppressing it. A foreground run whose Agent wait expired
 * also notifies; collecting any terminal run can suppress its report. Each session holds at most
 * one entry.
 */
function getConsumedSubagentResults(): Map<string, string> {
  // A hot reload can leave the pre-#987 Set on globalThis; replace it rather than call Map methods on it.
  if (!(globalThis.__piSubagentConsumedResults instanceof Map)) globalThis.__piSubagentConsumedResults = new Map();
  return globalThis.__piSubagentConsumedResults;
}

function markResultConsumed(run: SubagentRunIdentity): void {
  // A terminal run without `completedAt` (interrupted) never notifies, so there is nothing to drop.
  if (!run.completedAt) return;
  getConsumedSubagentResults().set(run.sessionId, run.completedAt);
}

/** Take the mark only when it names this very run; a mark left by an earlier run is ignored. */
function takeResultConsumed(run: SubagentRunIdentity): boolean {
  const consumed = getConsumedSubagentResults();
  if (!run.completedAt || consumed.get(run.sessionId) !== run.completedAt) return false;
  consumed.delete(run.sessionId);
  return true;
}

const PARENT_NOTIFICATION_TYPE = "pi-web:subagent-notification";

function parentNotificationMessage(run: SubagentRunInfo) {
  return {
    customType: PARENT_NOTIFICATION_TYPE,
    content: subagentNotificationText(run),
    display: true,
    details: subagentToolDetails(run),
  };
}

/** The parent's copy of this run's notification: the details name the run, as the consumed mark does. */
function isParentNotificationFor(message: unknown, run: SubagentRunIdentity): boolean {
  const candidate = message as { role?: unknown; customType?: unknown; details?: { sessionId?: unknown; completedAt?: unknown } } | undefined;
  return candidate?.role === "custom" && candidate.customType === PARENT_NOTIFICATION_TYPE
    && candidate.details?.sessionId === run.sessionId && candidate.details.completedAt === run.completedAt;
}

/**
 * Whether pi takes a steer queued at this `turn_end` before the parent's next model call. It
 * does not after an error or aborted response, which end the run, or once Stop aborted it; nor
 * into a parent that is itself a subagent and has used its turns (`max_turns`): a steer there
 * would start a turn past the limit, or make AgentSession run again after the limiter's `end`,
 * and a run that answered could end as failed. An earlier queued message goes first in
 * the `one-at-a-time` steering mode, so the report waits for a turn whose queue is empty.
 */
function canSteerAfterTurn(parent: HostSession, parentSessionId: string, message: unknown): boolean {
  const stopReason = (message as { stopReason?: unknown } | undefined)?.stopReason;
  if (stopReason === "error" || stopReason === "aborted") return false;
  if (parent.inner.agent.signal?.aborted) return false;
  if (parent.inner.agent.hasQueuedMessages()) return false;
  const stored = getSubagentRuns().get(parentSessionId);
  return stored?.turnLimitReached !== true && stored?.turnsUsed !== true;
}

/**
 * A run lives in `getSubagentRuns()` from dispatch until its result entry is written, so a
 * persisted `running` / `queued` status reaching `get()` without that entry (and without a running
 * wrapper) was left by a process that stopped mid-run and will never be finished. Report it as
 * `interrupted` so `get_subagent_result({ wait: true })` returns instead of polling forever, and
 * `resume` can pick the session up again.
 */
function settleOrphanedRun(run: SubagentRunInfo): SubagentRunInfo {
  return { ...run, status: settleOrphanedSubagentStatus(run.status) };
}

/** The status of a run this process still holds, so a listing does not have to guess from its file. */
export function getLiveSubagentStatus(sessionId: string): SubagentRunInfo["status"] | undefined {
  return getSubagentRuns().get(sessionId)?.run.status;
}

function findSubagentModel(runtime: ModelRuntime, reference: string) {
  const slash = reference.indexOf("/");
  // `provider/modelId` is a hint, as in pi's `--model`: the whole text may also be one provider's
  // own id that contains a slash (`zai/glm-5` on a gateway, OpenRouter's `anthropic/...` ids).
  const named = slash > 0 ? runtime.getModel(reference.slice(0, slash), reference.slice(slash + 1)) : undefined;
  if (named) return named;
  const matches = runtime.getModels().filter((model) => model.id === reference);
  if (matches.length > 1) throw new Error(`Subagent model is ambiguous; use provider/modelId: ${reference}`);
  return matches[0];
}

/**
 * Reads a model reference as pi's `--model` does: `provider/modelId` or a bare id, optionally
 * followed by `:<thinking level>`. The whole reference is tried first, so an id that itself
 * contains a colon (`qwen3:8b`) still matches; a suffix that is no thinking level never matches.
 */
export function parseSubagentModel(runtime: ModelRuntime, value: string | undefined) {
  if (!value?.trim()) return undefined;
  const requested = value.trim();
  const exact = findSubagentModel(runtime, requested);
  if (exact) return { model: exact };
  const colon = requested.lastIndexOf(":");
  const level = requested.slice(colon + 1);
  if (colon > 0 && isThinkingLevel(level)) {
    const model = findSubagentModel(runtime, requested.slice(0, colon));
    if (model) return { model, thinkingLevel: level };
  }
  throw new Error(`Subagent model not found: ${requested}`);
}

/**
 * The model the child is expected to run (the call's, else the profile's, else the parent's),
 * looked up early to size `input_files` before a worktree or child session exists (#1199). It
 * never throws: the child's model is resolved for real, and a bad reference refused, only after
 * the child's services have refreshed the shared runtime from models.json and registered its
 * extensions' providers. A reference this lookup misses leaves the files the flat limit.
 */
function expectedSubagentModel(
  runtime: ModelRuntime,
  callModel: string | undefined,
  profileModel: string | undefined,
  parentModel: AgentSessionLike["model"],
) {
  try {
    const reference = callModel?.trim() || profileModel?.trim();
    return reference ? parseSubagentModel(runtime, reference)?.model : parentModel;
  } catch {
    return undefined;
  }
}

/**
 * A session pinned to a read-only tool selection (the Read-only preset) keeps `Agent`, so it
 * refuses a child whose tools can write files or run commands: the child would do what the
 * pin keeps the parent from doing. Read-only profiles (explore, plan) and chat-only ones run.
 */
function refuseWriteCapableChild(parentContext: StartSubagentRequest["parentContext"], name: string, tools: () => readonly string[]): void {
  const selection = readSessionToolSelection(parentContext.sessionManager.getEntries());
  if (!isReadOnlySelection(selection)) return;
  // Looked up only under a read-only pin, so other parents never ask a reopened child for its tools.
  const writing = tools().filter(isWriteCapableTool);
  if (writing.length === 0) return;
  throw new Error(`This session uses a read-only tool selection, so it cannot run the "${name}" subagent, whose tools can change files or run commands (${writing.join(", ")}). Use a read-only profile such as "explore" or "plan", or switch the session to a preset that allows changes.`);
}

/**
 * Worktree isolation creates a new git branch and checkout on disk, mutating the repository even
 * when the child profile itself only has read-only tools.
 */
function refuseReadOnlyWorktreeIsolation(parentContext: StartSubagentRequest["parentContext"]): void {
  const selection = readSessionToolSelection(parentContext.sessionManager.getEntries());
  if (!isReadOnlySelection(selection)) return;
  throw new Error("This session uses a read-only tool selection, so it cannot create a git worktree for an isolated subagent. Omit isolation: \"worktree\", or switch the session to a preset that allows changes.");
}

function parentContextText(parent: HostSession): string {
  return serializeParentContext(parent.inner.sessionManager.buildSessionContext().messages, SUBAGENT_CONTEXT_LIMIT);
}

/**
 * pi creates a session file only once the session holds a user or assistant message, so a run
 * that ended before its prompt reached the model (stopped while queued or connecting MCP servers,
 * a provider without credentials) kept its metadata and result in memory only. Once the idle
 * child's wrapper was released, `get_subagent_result` and `resume` answered `Subagent not found`
 * for an id the parent had been given, and the session left the sidebar. Write the file when the
 * child is dispatched; `setSessionFile()` reloads it, so pi appends every later entry to it.
 */
function persistChildSession(sessionManager: SessionManager): void {
  const sessionFile = sessionManager.getSessionFile();
  if (!sessionFile || existsSync(sessionFile)) return;
  if (!writeUnflushedSession(sessionManager, sessionFile)) return;
  sessionManager.setSessionFile(sessionFile);
}

async function cleanupWorktree(
  parentCwd: string,
  worktree: { path: string; branch: string } | undefined,
): Promise<string | undefined> {
  if (!worktree) return undefined;
  try {
    await removeWorktree(parentCwd, worktree.path);
    return undefined;
  } catch (error) {
    return `Worktree retained at ${worktree.path}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * Writes a settled run's result entry, which `readSubagentRun()` reads back, and returns the run as
 * recorded. An isolated run's entry keeps whether its worktree path still exists now, which decides
 * what the parent is told about it, live and read back alike (#1202): a checkout removed during
 * the run is gone though git's removal then failed, and a resumed run removes nothing.
 */
function recordResult(sessionManager: SessionManager, run: SubagentRunInfo): SubagentRunInfo {
  const recorded = run.worktreePath ? { ...run, worktreeExists: existsSync(run.worktreePath) } : run;
  const entry: SubagentResultMetadata = {
    version: 1,
    status: recorded.status as SubagentResultMetadata["status"],
    completedAt: recorded.completedAt!,
    ...(recorded.result ? { result: recorded.result } : {}),
    ...(recorded.error ? { error: recorded.error } : {}),
    ...(recorded.worktreeCleanupError ? { worktreeCleanupError: recorded.worktreeCleanupError } : {}),
    ...(recorded.worktreeExists !== undefined ? { worktreeExists: recorded.worktreeExists } : {}),
  };
  sessionManager.appendCustomEntry(SUBAGENT_RESULT_TYPE, entry);
  return recorded;
}

/**
 * The model runtime a child of `parent` runs on: its parent's, so the parent's model is there
 * even when a provider only the parent's extensions registered serves it, which a child that
 * loads no extensions could not register itself. Spawn uses it, and a resume that reopens the
 * child passes it on (startRpcSession() takes it from an open parent otherwise).
 */
function childModelRuntime(parent: HostSession): ModelRuntime {
  return (parent.inner as unknown as { modelRuntime: ModelRuntime }).modelRuntime;
}

export function createSubagentController(
  dependencies: SubagentRuntimeDependencies,
): SubagentController {
  /**
   * Queue a child's run and settle it: shared by `start` and `resume`, which differ only in how
   * they set the child up. Records the run (`getSubagentRuns()`) at once, ties a foreground run
   * to the parent's abort signal, and, when the queue starts it, prompts the child, waits out a
   * compaction's continuation and classifies how it ended. `cleanup` runs once the run is over,
   * started or not (an isolated child's worktree), and its error goes into the result.
   */
  function dispatchRun(params: {
    initialRun: SubagentRunInfo;
    parentSessionId: string;
    manager: SessionManager;
    inner: TurnLimitedSession;
    session: HostSession | void;
    task: string;
    turnLimit: number | undefined;
    runInBackground: boolean;
    signal?: AbortSignal;
    onUpdate?: (run: SubagentRunInfo) => void;
    cleanup?: () => Promise<string | undefined>;
  }): SubagentExecution {
    const { initialRun, parentSessionId, manager, inner, session, task, turnLimit, runInBackground, signal, onUpdate, cleanup } = params;
    const sessionId = initialRun.sessionId;
    let resolveCompletion!: (run: SubagentRunInfo) => void;
    const completion = new Promise<SubagentRunInfo>((resolve) => { resolveCompletion = resolve; });
    const stored: StoredSubagentExecution = {
      run: initialRun,
      completion,
      abortRequested: false,
      dispatchedAt: Date.now(),
      manager,
      runStart: manager.getEntries().length,
    };
    getSubagentRuns().set(sessionId, stored);
    onUpdate?.(initialRun);
    dependencies.invalidateSessionList();

    const handleParentAbort = () => {
      stored.abortRequested = true;
      if (stored.run.status === "queued") stored.cancelQueued?.();
      else if (stored.mcpWait) stored.mcpWait.abort();
      else void inner.abort();
    };
    if (!runInBackground) {
      if (signal?.aborted) handleParentAbort();
      else signal?.addEventListener("abort", handleParentAbort, { once: true });
    }

    /** Record how the run ended (after `cleanup`) and let it go. */
    const settle = async (ended: SubagentRunInfo): Promise<SubagentRunInfo> => {
      const cleanupError = await cleanup?.();
      const result = recordResult(manager, cleanupError ? { ...ended, worktreeCleanupError: cleanupError } : ended);
      stored.run = result;
      onUpdate?.(result);
      getSubagentRuns().delete(sessionId);
      dependencies.invalidateSessionList();
      return result;
    };

    const runToResult = async (): Promise<SubagentRunInfo> => {
      // Reached only when the abort fires while the run is being queued, before `cancelQueued`
      // is set; a run aborted later in the queue ends in `finishQueuedAbort`.
      if (stored.abortRequested) {
        return settle({ ...initialRun, status: "aborted", completedAt: new Date().toISOString() });
      }
      stored.run = { ...stored.run, status: "running" };
      stored.runStartedAt = Date.now();
      manager.appendCustomEntry(SUBAGENT_STATUS_TYPE, { version: 1, status: "running" });
      onUpdate?.(stored.run);
      dependencies.invalidateSessionList();
      const limiter = installTurnLimiter(inner, stored, turnLimit);
      let result: SubagentRunInfo;
      // A resumed child's earlier runs are on the same branch; only this run's answers are its result.
      const runStart = stored.runStart ?? manager.getEntries().length;
      try {
        if (session && !session.isAlive()) throw new Error(CLOSED_BEFORE_RUN);
        await prepareChildMcp(session, stored);
        await inner.prompt(task, { source: "rpc" });
        const continuation = session?.waitForCompactionContinuation?.();
        if (continuation) await continuation;
        const text = runResultText(manager, runStart);
        const stop = stored.abortRequested ? undefined : lastAssistantStop(manager);
        const aborted = stored.abortRequested || stop?.aborted === true;
        const errorMessage = aborted ? undefined : stop?.error ?? limiter?.error();
        result = {
          ...initialRun,
          status: aborted ? "aborted" : errorMessage ? "failed" : "completed",
          completedAt: new Date().toISOString(),
          ...(text ? { result: text } : {}),
          ...(errorMessage ? { error: errorMessage } : {}),
        };
      } catch (error) {
        const text = runResultText(manager, runStart);
        const aborted = stored.abortRequested || signal?.aborted;
        result = {
          ...initialRun,
          status: aborted ? "aborted" : "failed",
          completedAt: new Date().toISOString(),
          ...(text ? { result: text } : {}),
          ...(!aborted ? { error: error instanceof Error ? error.message : String(error) } : {}),
        };
      } finally {
        limiter?.restore();
        signal?.removeEventListener("abort", handleParentAbort);
      }
      return settle(result);
    };
    const execute = async (): Promise<SubagentRunInfo> => {
      try {
        return await runToResult();
      } finally {
        if (dropSubagentRun(sessionId, stored)) dependencies.invalidateSessionList();
      }
    };
    const finishQueuedAbort = async () => {
      if (stored.run.status !== "queued") return;
      try {
        resolveCompletion(await settle({ ...initialRun, status: "aborted", completedAt: new Date().toISOString() }));
      } finally {
        if (dropSubagentRun(sessionId, stored)) dependencies.invalidateSessionList();
      }
    };

    let queued: ReturnType<SubagentQueue<SubagentRunInfo>["enqueue"]>;
    try {
      queued = getSubagentQueue().enqueue(parentSessionId, readSubagentSettings().maxConcurrent, execute, (state) => {
        if (state === "queued") manager.appendCustomEntry(SUBAGENT_STATUS_TYPE, { version: 1, status: "queued" });
        stored.run = { ...stored.run, status: state };
        onUpdate?.(stored.run);
        dependencies.invalidateSessionList();
      }, finishQueuedAbort);
    } catch (error) {
      signal?.removeEventListener("abort", handleParentAbort);
      if (dropSubagentRun(sessionId, stored)) dependencies.invalidateSessionList();
      throw error;
    }
    stored.cancelQueued = queued.cancel;
    if (stored.abortRequested) queued.cancel();
    void queued.promise.then(resolveCompletion, (error) => {
      if (dropSubagentRun(sessionId, stored)) dependencies.invalidateSessionList();
      resolveCompletion({ ...initialRun, status: "failed", completedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) });
    });
    return { run: stored.run, completion };
  }

  async function start(request: StartSubagentRequest): Promise<SubagentExecution> {
    const enabled = dependencies.isBuiltInSubagentsEnabled ?? isBuiltInSubagentsEnabled;
    if (!enabled()) throw new Error("Pi Web built-in sub-agents are disabled");
    const parentSessionId = request.parentContext.sessionManager.getSessionId();
    const parent = dependencies.getSession(parentSessionId);
    if (!parent?.isAlive()) throw new Error("Parent session is no longer available");
    if (!parent.sessionFile) throw new Error("Parent session must be persisted before starting a subagent");

    let isolatedWorktree: { path: string; branch: string } | undefined;
    try {
      const profile = resolveSubagentProfile(parent.cwd, request.profile);
      if (!profile) throw new Error(`Unknown or disabled subagent profile: ${request.profile}`);
      const runInBackground = request.runInBackground ?? profile.runInBackground;
      const isolation = profile.isolation === "off" ? undefined : request.isolation ?? profile.isolation;
      refuseWriteCapableChild(request.parentContext, profile.name, () => profile.tools);
      if (isolation === "worktree") {
        refuseReadOnlyWorktreeIsolation(request.parentContext);
      }

      const parentModelRuntime = childModelRuntime(parent);
      // Sized by the window of the model expected to read the copy, and refused before a worktree
      // or child session exists.
      const inputFiles = loadSubagentInputFiles(parent.cwd, request.inputFiles ?? [], subagentInputLimits(
        expectedSubagentModel(parentModelRuntime, request.model, profile.model, parent.inner.model),
      ));
      if (isolation === "worktree") {
        // Match /api/worktrees (#1972): worktree creation checks out the enclosing repository,
        // auto-allows the checkout as a file root, and inherits the parent folder's project trust.
        if (await isWorktreeRoot(parent.cwd) === false) {
          throw new Error("Worktree isolation can only be used from a repository or worktree root");
        }
        isolatedWorktree = await addWorktree(parent.cwd, `pi-web-agent-${randomUUID()}`);
      }
      const childCwd = isolatedWorktree?.path ?? parent.cwd;
      const inheritContext = profile.inheritContext;
      // `parseProfileFile` already floors a positive profile `max_turns`, so it is an integer or absent.
      const turnLimit = profile.maxTurns;

      const agentDir = getAgentDir();
      // The child runs on the parent session's trust, as pi's `--approve` / `--no-approve`
      // decide a run: read once here, never written. Created trusted by default, a child
      // that loads no resources read the project settings of a folder never trusted; and
      // an isolated run's throwaway worktree has no decision of its own to find.
      const projectTrusted = getProjectTrustStatus(parent.cwd, agentDir).trusted;
      const settingsManager = SettingsManager.create(childCwd, agentDir, { projectTrusted });
      const inheritedParentContext = inheritContext
        ? `The following is the active conversation context from the parent session. Use it only as background for the delegated task:\n${parentContextText(parent)}`
        : undefined;
      const promptPlan = buildSubagentPromptPlan({
        profileSystemPrompt: profile.systemPrompt,
        tools: profile.tools,
        loadSkills: profile.loadSkills,
        loadExtensions: profile.loadExtensions,
        promptMode: profile.promptMode,
        task: appendSubagentInputFiles(request.task, inputFiles),
        inheritedParentContext,
      });
      const parentCodemodeEnabled = parent.inner.getActiveToolNames().includes("codemode");
      const wantsCodemode = profile.codemode === "on"
        || (profile.codemode === "inherit" && parentCodemodeEnabled);
      if (promptPlan.chatOnly && profile.codemode === "on") {
        throw new Error("Code mode cannot be enabled for a chat-only subagent profile");
      }
      // A chat-only profile remains chat-only when inheritance is selected. An explicit `on`
      // is rejected above so it cannot silently grant a script capability to tools:none.
      const codemodeEnabled = !promptPlan.chatOnly && wantsCodemode;
      if (promptPlan.chatOnly && profile.mcp === "on") {
        throw new Error("MCP cannot be enabled for a chat-only subagent profile");
      }
      const mcpEnabled = profile.mcp === "on";
      const chatOnly = promptPlan.chatOnly;
      const { appendSystemPrompt, delegatedTask } = promptPlan;
      const skillsBinding = createSubagentSkillsBinding({
        loadSkills: profile.loadSkills,
        skills: profile.skills,
        exactSystemPrompt: promptPlan.exactSystemPrompt,
      });
      const codemodeExtension = codemodeEnabled
        ? await createSubagentCodemodeExtension({
            agentDir,
            cwd: childCwd,
            projectTrusted: () => settingsManager.isProjectTrusted(),
          })
        : undefined;
      // The policy reads the child's tools once they are resolved below.
      const mcpScope: { tools: readonly string[]; allExtensionTools?: boolean } = { tools: [] };
      const mcp = mcpEnabled
        ? await createSubagentMcpExtensions({
            agentDir,
            cwd: childCwd,
            projectTrusted: () => settingsManager.isProjectTrusted(),
            codemode: codemodeEnabled,
          })
        : undefined;
      const projectCommandExtensions = chatOnly
        ? []
        : createProjectCommandShellExtensions({
            cwd: childCwd,
            settings: settingsManager,
            // Extension tools are discovered only after the loader runs. Either
            // shell name can then resolve to the other built-in, so prepare both
            // inactive adapters. Only activeTools below grants shell access.
            tools: profile.loadExtensions
              ? ["bash", "powershell"]
              : resolveShellTools(profile.tools, settingsManager.getDefaultTools()),
          });
      const extensionFactories = [
        ...(codemodeExtension ? [codemodeExtension] : []),
        ...(mcp ? [...mcp.extensions, createSubagentMcpPolicyExtension(() => mcpScope)] : []),
        ...(skillsBinding.loaderOptions.extensionFactories ?? []),
        ...projectCommandExtensions,
      ];
      const baseExtensionLoaderOptions = subagentExtensionLoaderOptions(
        { ...profile, mcp: mcpEnabled },
        configuredPackageRoots(childCwd, agentDir, settingsManager),
      );
      const extensionsOverride = projectCommandExtensions.length > 0
        ? (base: Parameters<typeof preferUserProjectCommandExtensions>[0]) => preferUserProjectCommandExtensions(
            baseExtensionLoaderOptions.extensionsOverride ? baseExtensionLoaderOptions.extensionsOverride(base) : base,
          )
        : baseExtensionLoaderOptions.extensionsOverride;
      if (!chatOnly) initTheme();
      const services = await createAgentSessionServices({
        cwd: childCwd,
        agentDir,
        modelRuntime: parentModelRuntime,
        settingsManager,
        resourceLoaderOptions: {
          ...baseExtensionLoaderOptions,
          ...(extensionsOverride ? { extensionsOverride } : {}),
          ...skillsBinding.loaderOptions,
          ...(extensionFactories.length > 0 ? { extensionFactories } : {}),
          ...subagentPromptLoaderOptions({
            appendSystemPrompt,
            exactSystemPrompt: promptPlan.exactSystemPrompt,
          }),
        },
      });

      if (codemodeEnabled && !services.resourceLoader.getExtensions().extensions.some((extension) => extension.tools.has("codemode"))) {
        throw new Error("Code mode is unavailable: builtin:codemode was not registered");
      }

      // `ext:` selectors that `disallowed_tools` cancels out leave an empty list, which admits none.
      const allExtensionTools = profile.loadExtensions && profile.extensionTools === undefined;
      // Pi Web's host shell extensions stand in for built-in bash/powershell (ADR 0001), not user extensions.
      const loadedExtensions = services.resourceLoader.getExtensions().extensions
        .filter((extension) => !isProjectCommandExtensionPath(extension.path));
      const extensionToolNames = profile.loadExtensions
        ? profile.extensionTools !== undefined
          ? selectSubagentExtensionTools(
            loadedExtensions,
            profile.extensionTools,
            profile.disallowedExtensionTools,
          )
          : loadedExtensions.flatMap((extension) => [...extension.tools.keys()])
        : [];
      const activeTools = resolveShellTools(
        withSubagentExtensionTools(profile.tools, extensionToolNames),
        settingsManager.getDefaultTools(),
      );
      if (codemodeEnabled && !activeTools.includes("codemode")) activeTools.push("codemode");
      mcpScope.tools = activeTools;
      mcpScope.allExtensionTools = allExtensionTools;

      const sessionManager = isolatedWorktree
        ? SessionManager.create(childCwd, undefined, { parentSession: parent.sessionFile })
        : SessionManager.create(parent.cwd, undefined, { parentSession: parent.sessionFile });
      const createdAt = new Date().toISOString();
      const metadata: SubagentMetadata = {
        version: 1,
        parentSessionId,
        parentSessionPath: parent.sessionFile,
        parentToolCallId: request.parentToolCallId,
        profile: profile.name,
        description: request.description.trim() || profile.displayName,
        task: request.task,
        runInBackground,
        createdAt,
        resourceSnapshot: {
          version: 1,
          appendSystemPrompt: [...appendSystemPrompt],
          tools: [...activeTools],
          ...(codemodeEnabled ? { codemode: true as const } : {}),
          ...(mcpEnabled ? { mcp: true as const } : {}),
          loadSkills: profile.loadSkills,
          ...(profile.skills !== undefined ? { skills: [...profile.skills] } : {}),
          loadExtensions: profile.loadExtensions,
          ...(allExtensionTools ? { allExtensionTools: true } : {}),
          ...(profile.extensions !== undefined ? { extensions: [...profile.extensions] } : {}),
          ...(promptPlan.exactSystemPrompt !== undefined ? { exactSystemPrompt: promptPlan.exactSystemPrompt } : {}),
        },
        ...(isolatedWorktree ? { worktreePath: isolatedWorktree.path, worktreeBranch: isolatedWorktree.branch } : {}),
      };
      sessionManager.appendCustomEntry(SUBAGENT_META_TYPE, metadata);
      sessionManager.appendSessionInfo(metadata.description);

      // A `:level` suffix travels with its model. As with pi's `--thinking` over `--model x:level`,
      // the profile's own `thinking` beats a suffix on the profile's model, while a call naming
      // a model with a suffix chose both for this run.
      const callModel = parseSubagentModel(parentModelRuntime, request.model);
      const profileModel = callModel ? undefined : parseSubagentModel(parentModelRuntime, profile.model);
      const thinking = callModel?.thinkingLevel
        ?? profile.thinking
        ?? profileModel?.thinkingLevel
        ?? parent.inner.agent.state?.thinkingLevel;
      if (thinking && !isThinkingLevel(thinking)) {
        throw new Error(`Invalid subagent thinking level: ${thinking}`);
      }
      const parentModel = parent.inner.model as ReturnType<ModelRuntime["getModel"]>;
      const { session: inner } = await createAgentSessionFromServices({
        services,
        sessionManager,
        model: (callModel ?? profileModel)?.model ?? parentModel,
        ...(thinking ? { thinkingLevel: thinking as ThinkingLevel } : {}),
        ...subagentToolOptions({ tools: activeTools, allExtensionTools, mcp: mcpEnabled }),
      });
      persistChildSession(sessionManager);
      skillsBinding.setActiveToolsGetter(() => inner.getActiveToolNames());
      const childSession = dependencies.registerSession(inner, {
        ...(skillsBinding.getExactSystemPrompt !== undefined
          ? { exactSystemPrompt: skillsBinding.getExactSystemPrompt }
          : {}),
        chatOnly,
        ...(mcp?.mcpHost ? { mcpHost: mcp.mcpHost } : {}),
      });

      const initialRun: SubagentRunInfo = {
        sessionId: inner.sessionId,
        sessionPath: inner.sessionFile ?? sessionManager.getSessionFile() ?? "",
        parentSessionId,
        parentToolCallId: request.parentToolCallId,
        profile: profile.name,
        description: metadata.description,
        task: request.task,
        runInBackground,
        status: "queued",
        createdAt,
        ...(isolatedWorktree ? { worktreePath: isolatedWorktree.path, worktreeBranch: isolatedWorktree.branch } : {}),
      };

      return dispatchRun({
        initialRun,
        parentSessionId,
        manager: sessionManager,
        inner,
        session: childSession,
        task: delegatedTask,
        turnLimit,
        runInBackground,
        signal: request.signal,
        onUpdate: request.onUpdate,
        cleanup: () => cleanupWorktree(parent.cwd, isolatedWorktree),
      });
    } catch (error) {
      if (isolatedWorktree) {
        try { await removeWorktree(parent.cwd, isolatedWorktree.path); } catch { /* preserve setup failure and avoid force deletion */ }
      }
      throw error;
    }
  }

  async function resume(request: ResumeSubagentRequest): Promise<SubagentExecution> {
    const enabled = dependencies.isBuiltInSubagentsEnabled ?? isBuiltInSubagentsEnabled;
    if (!enabled()) throw new Error("Pi Web built-in sub-agents are disabled");
    const parentSessionId = request.parentContext.sessionManager.getSessionId();
    const existing = await get(request.sessionId);
    if (!existing) throw new Error(`Subagent not found: ${request.sessionId}`);
    if (existing.parentSessionId !== parentSessionId) throw new Error("Subagent does not belong to this parent session");
    if (existing.status === "running" || existing.status === "queued") throw new Error("Subagent is already running");
    const parent = dependencies.getSession(parentSessionId);
    if (!parent?.isAlive()) throw new Error("Parent session is no longer available");
    const sessionPath = existing.sessionPath || await dependencies.resolveSessionPath(request.sessionId);
    if (!sessionPath) throw new Error(`Subagent session file not found: ${request.sessionId}`);
    let wrapper = dependencies.getSession(request.sessionId);
    if (!wrapper?.isAlive()) {
      wrapper = await dependencies.reopenSession(request.sessionId, sessionPath, { parentModelRuntime: childModelRuntime(parent) });
    }
    if (!wrapper.isAlive()) throw new Error("Subagent session is no longer available");
    if (wrapper.isRunning()) throw new Error("Subagent is already running");
    // Checked again after the awaits above: two parallel `resume` calls of one child both read it
    // settled, and the second would replace the first's stored run and prompt the session twice.
    // Nothing below awaits before dispatchRun() stores this run.
    if (getSubagentRuns().has(request.sessionId)) throw new Error("Subagent is already running");
    refuseWriteCapableChild(request.parentContext, existing.profile, () => wrapper.inner.getActiveToolNames());
    // The run prompts the SDK session directly, past the wrapper's `send()`, so refuse here as
    // `send()` does: an isolated child's worktree is removed when its run ends, and a run in the
    // missing folder would only let the model's tools fail (and `write` recreate it outside git).
    // The error reaches the model, so it also says what to do instead.
    if (!existsSync(wrapper.cwd)) throw new Error(`Directory does not exist: ${wrapper.cwd}. Start a new subagent instead.`);

    const runInBackground = request.runInBackground ?? existing.runInBackground;
    const initialRun: SubagentRunInfo = {
      ...existing,
      parentToolCallId: request.parentToolCallId,
      task: request.task,
      description: request.description.trim() || existing.description,
      runInBackground,
      status: "queued",
      completedAt: undefined,
      result: undefined,
      error: undefined,
      // Resume removes no worktree: this run's result says only whether it is still there.
      worktreeCleanupError: undefined,
      worktreeExists: undefined,
      resumed: true,
    };
    const manager = wrapper.inner.sessionManager;
    // A spawn names the child after its description; a resume with a new one renames it (#1735),
    // through `setSessionName()` as pi's `/name` does, since the wrapper holds the session.
    const resumedDescription = request.description.trim();
    if (resumedDescription && resumedDescription !== manager.getSessionName()) {
      wrapper.inner.setSessionName(resumedDescription);
    }
    return dispatchRun({
      initialRun,
      parentSessionId,
      manager,
      inner: wrapper.inner as unknown as TurnLimitedSession,
      session: wrapper,
      task: request.task,
      // The profile's turn limit holds for a resumed run as for the first, from zero again.
      turnLimit: resolveSubagentProfile(parent.cwd, existing.profile)?.maxTurns,
      runInBackground,
      signal: request.signal,
      onUpdate: request.onUpdate,
    });
  }

  async function get(sessionId: string): Promise<SubagentRunInfo | null> {
    const stored = getSubagentRuns().get(sessionId);
    if (stored) return stored.run;
    const wrapper = dependencies.getSession(sessionId);
    if (wrapper?.isAlive()) {
      const run = readSubagentRun(
        wrapper.inner.sessionManager.getEntries(),
        sessionId,
        wrapper.sessionFile,
      );
      if (run && wrapper.isRunning()) return { ...run, status: "running" };
      if (run) return settleOrphanedRun(run);
    }
    const sessionPath = await dependencies.resolveSessionPath(sessionId);
    if (!sessionPath) return null;
    const manager = SessionManager.open(sessionPath);
    const run = readSubagentRun(manager.getEntries(), sessionId, sessionPath);
    return run && settleOrphanedRun(run);
  }

  /**
   * A running run's progress, read-only: it reads the stored run and the child's session
   * entries, never marks a result consumed, settles or notifies. Only the session that
   * started the run may read it, and its caller id must be present.
   */
  function getProgress(sessionId: string, parentSessionId: string): SubagentProgress | null {
    const stored = getSubagentRuns().get(sessionId);
    if (!stored || !parentSessionId || stored.run.parentSessionId !== parentSessionId) return null;
    if (stored.run.status !== "queued" && stored.run.status !== "starting" && stored.run.status !== "running") return null;
    if (!stored.manager || stored.runStart === undefined) return null;
    const wrapper = dependencies.getSession(sessionId);
    return buildSubagentProgress({
      status: stored.run.status,
      entries: stored.manager.getEntries(),
      from: stored.runStart,
      activeTools: wrapper?.getActiveToolExecutions?.() ?? [],
      elapsedMs: stored.runStartedAt === undefined ? 0 : Math.max(0, Date.now() - stored.runStartedAt),
    });
  }

  async function steer(sessionId: string, message: string): Promise<void> {
    const wrapper = dependencies.getSession(sessionId);
    if (!wrapper?.isAlive() || !wrapper.isRunning()) throw refusal("Subagent is not running", 409);
    if (getSubagentRuns().get(sessionId)?.turnLimitReached) throw refusal("Subagent reached its turn limit and is stopping; resume it to continue", 409);
    if (!message.trim()) throw refusal("Steering message is required", 400);
    await wrapper.inner.steer(message.trim());
  }

  async function notifyParent(run: SubagentRunInfo): Promise<void> {
    const pending = { sessionId: run.sessionId, parentSessionId: run.parentSessionId, completedAt: run.completedAt, since: Date.now() };
    const notifications = getParentNotifications();
    notifications.add(pending);
    try {
      await deliverParentNotification(run, () => notifications.delete(pending));
    } finally {
      notifications.delete(pending);
    }
  }

  async function deliverParentNotification(run: SubagentRunInfo, onTurnStarted: () => void): Promise<void> {
    if (takeResultConsumed(run)) return;
    let parent = dependencies.getSession(run.parentSessionId);
    if (!parent?.isAlive()) {
      const sessionFile = await dependencies.resolveSessionPath(run.parentSessionId);
      if (!sessionFile) throw new Error(`Parent session not found: ${run.parentSessionId}`);
      parent = await dependencies.reopenSession(run.parentSessionId, sessionFile);
    }
    await parent.waitUntilReady();
    // A running parent takes the report into its current run (`steerIntoRun()`); one whose run
    // ends before the report got in is woken below once idle, as an idle parent is at once.
    while (parent.isAlive() && parent.isRunning()) {
      const outcome = await steerIntoRun(parent, run);
      if (outcome === "consumed") return;
      // The parent's run stands for this result from here: its end must not see it as pending.
      if (outcome === "delivered") return onTurnStarted();
    }
    if (takeResultConsumed(run)) return;
    if (!parent.isAlive()) throw new Error(`Parent session is no longer available: ${run.parentSessionId}`);
    const delivery = parent.inner.sendCustomMessage(parentNotificationMessage(run), { deliverAs: "followUp", triggerTurn: true });
    // pi starts the turn before its first await, and resolves only once that turn settled. From
    // here the parent's own run stands for this result: its end must not see the result as pending.
    if (parent.isRunning()) onTurnStarted();
    await delivery;
  }

  /**
   * Hand the report to a running parent as a steer, so its next model call in this run sees it.
   * The steer is queued only at a turn boundary (`turn_end`, after the tool batch), when pi polls
   * steering right away: a `get_subagent_result` call in that batch has returned and marked the
   * result consumed by then, so the parent never gets the report twice, and no Stop or
   * `clear_queue` can drop the queued message unseen. It is a custom message, which pi keeps out of
   * the composer's queue rows (they list steer texts), so it is never recalled as the user's text.
   * Resolves `delivered` once pi put it into the parent's context, `consumed` when the parent
   * collected the result itself, and `idle` when the run ended before the report got in (Stop,
   * an error, the report arriving after the run's last turn): the caller then wakes the parent.
   */
  function steerIntoRun(parent: HostSession, run: SubagentRunInfo): Promise<"delivered" | "consumed" | "idle"> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome: "delivered" | "consumed" | "idle") => {
        if (settled) return;
        settled = true;
        clearInterval(idleCheck);
        // pi's emit loop walks its listener array, which unsubscribing splices: leaving inside the
        // handler would make the next listener (another child's report) miss this event.
        queueMicrotask(unsubscribe);
        resolve(outcome);
      };
      const unsubscribe = parent.inner.subscribe((event) => {
        if (settled) return;
        if (event.type === "message_end" && isParentNotificationFor(event.message, run)) return finish("delivered");
        if (event.type !== "turn_end") return;
        if (takeResultConsumed(run)) return finish("consumed");
        if (!canSteerAfterTurn(parent, run.parentSessionId, event.message)) return;
        parent.inner.sendCustomMessage(parentNotificationMessage(run), { deliverAs: "steer" }).catch((error) => {
          console.error("[pi-web] failed to steer subagent completion:", error instanceof Error ? error.message : error);
        });
      });
      const idleCheck = setInterval(() => {
        if (!parent.isAlive() || !parent.isRunning()) finish("idle");
      }, PARENT_IDLE_POLL_MS);
    });
  }

  async function abort(sessionId: string): Promise<void> {
    const wrapper = dependencies.getSession(sessionId);
    const stored = getSubagentRuns().get(sessionId);
    if (stored?.run.status === "queued") {
      stored.abortRequested = true;
      if (!stored.cancelQueued?.()) throw refusal("Subagent is no longer queued", 409);
      return;
    }
    // Still connecting its MCP servers: no run to stop yet, so the wait ends instead.
    if (stored?.mcpWait) {
      stored.abortRequested = true;
      stored.mcpWait.abort();
      return;
    }
    if (!wrapper?.isAlive() || !wrapper.isRunning()) throw refusal("Subagent is not running", 409);
    if (stored) stored.abortRequested = true;
    await wrapper.inner.abort();
  }

  function settleDirectTurn(sessionId: string, aborted: boolean): void {
    // A run in the map records its own result, and a settled run keeps its report.
    if (getSubagentRuns().has(sessionId)) return;
    const wrapper = dependencies.getSession(sessionId);
    if (!wrapper?.isAlive()) return;
    const manager = wrapper.inner.sessionManager;
    const run = readSubagentRun(manager.getEntries(), sessionId, wrapper.sessionFile);
    if (!run || (run.status !== "running" && run.status !== "queued")) return;
    const text = wrapper.inner.getLastAssistantText()?.trim();
    const stop = aborted ? undefined : lastAssistantStop(manager);
    recordResult(manager, {
      ...run,
      status: aborted || stop?.aborted ? "aborted" : stop?.error ? "failed" : "completed",
      completedAt: new Date().toISOString(),
      ...(text ? { result: text } : {}),
      ...(stop?.error ? { error: stop.error } : {}),
    });
    dependencies.invalidateSessionList();
  }

  return {
    extensionRuntime: { start, resume, get, steer, abort, notifyParent, markResultConsumed, getProgress },
    get,
    steer,
    abort,
    settleDirectTurn,
  };
}
