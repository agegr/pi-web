import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { createAgentSessionFromServices, createAgentSessionServices, createEventBus, getAgentDir, initTheme, SessionManager, SettingsManager, type ModelRuntime } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "crypto";
import { existsSync } from "fs";
import { llamaCppExtension } from "./pi-sdk-internals";
import { resolveVisibleModels, selectInitialModelScope } from "./model-scope";
import { findDeferredModel, findDeferredStartupModel, rememberProviderModels } from "./deferred-provider-models";
import {
  createProjectCommandBashExtension,
  createProjectCommandPowerShellExtension,
  createProjectCommandShellExtensions,
  preferUserBashExtension,
  preferUserPowerShellExtension,
  preferUserProjectCommandExtensions,
} from "./project-command-env";
import { cacheSessionPath, catalogFirstMessage, getLatestModelChange, invalidateSessionListCache, invalidateSessionManagerCache, invalidateSessionPathCache, readLatestSessionEntryId, resolveSessionPath, takeSessionManager } from "./session-reader";
import { isBlankUserMessage } from "./message-display";
import { sessionNotificationTitle } from "./session-fork-name";
import { realPathOrResolved } from "./paths";
import { getProjectTrustStatus, projectTrustReloadOptions } from "./project-trust";
import { notifySessionComplete, notifySessionWaiting } from "./web-push";
import type {
  SessionEntry,
  SessionInfo,
  SessionMessageEntry,
  SubagentSessionStatus,
} from "./types";
import { WebPluginHost } from "./web-plugins";
import { createRemoteExtension } from "./remote-extension";
import { rememberRemoteSessionWorkspace } from "./remote-connection";
import {
  createSubagentExtension,
  preferPiWebSubagentExtension,
} from "./subagent-extension";
import {
  listSubagentProfiles,
  hasSubagentResourceSnapshot,
  readSubagentParentSessionId,
  readSubagentRun,
  readSubagentSessionResources,
  settleOrphanedSubagentStatus,
  configuredPackageRoots,
  subagentExtensionLoaderOptions,
  subagentToolOptions,
} from "./subagents";
import {
  hasSideMetadata,
  readSideRelation,
  sideExecutableToolNames,
  sideRequestToolNames,
} from "./side-session";
import { createSideChatToolPolicyExtension } from "./side-tool-policy";
import { createSubagentController, getLiveSubagentStatus } from "./subagent-runtime";
import { isBuiltInSubagentsEnabled } from "./subagent-settings";
import { resolveShellTools } from "./powershell-settings";
import { CHAT_ONLY_RESOURCE_LOADER_OPTIONS, contextFilesSystemPrompt } from "./chat-only";
import { createExactSystemPromptExtension } from "./exact-system-prompt";
import { prepareGitBranchSource } from "./extension-frame";
import {
  createPiWebBuiltinExtensions,
  createSideChatBuiltinExtensions,
  createSubagentCodemodeExtension,
  createSubagentMcpExtensions,
} from "./builtin-extensions";
import type { DebugMcpHost, DebugSessionLifecycle, DebugWrapperSnapshot } from "./debug-types";
import { createReadOnlyMcpPolicyExtension, createSubagentMcpPolicyExtension } from "./mcp-read-only-policy";
import { createSubagentSkillsBinding } from "./subagent-skills";
import { subagentPromptLoaderOptions } from "./subagent-prompt";
import { collectStartupIssues, limitStartupNotices } from "./startup-issues";
import {
  appendClearedSessionToolSelection,
  appendSessionToolSelection,
  readSessionToolSelection,
  validateSessionToolSelection,
} from "./session-tool-selection";
import { isThinkingLevel } from "./thinking-levels";
import {
  AgentSessionWrapper,
  SDK_DEFAULT_THINKING_LEVEL,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_SHUTDOWN_DEADLINE_MS,
  chatOnlyExtensionModelError,
  isReadOnlyCommand,
  resolveActiveToolNames,
  type RpcSessionStartOptions,
} from "./agent-session-wrapper";
import { readSessionLifecycles, recordSessionStart } from "./rpc-session-lifecycle";
import { refusal } from "./errors";

// The wrapper is in lib/agent-session-wrapper.ts; its public names stay importable from here.
export { AgentSessionWrapper, MCP_WAIT_STOPPED_MESSAGE, SESSION_IDLE_TIMEOUT_MS, resolveActiveToolNames, resolveSessionIdleTimeoutMs, resolveSessionShutdownDeadlineMs } from "./agent-session-wrapper";
export type { AgentEvent, RpcSessionStartOptions } from "./agent-session-wrapper";

// ============================================================================
// Session registry
// ============================================================================

declare global {
  var __piSessions: Map<string, AgentSessionWrapper> | undefined;
  var __piStartLocks: Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> | undefined;
  /** Debug panel: the id a `__new__…`/`__recreate__…` start registered its wrapper under, while its lock is held. */
  var __piStartRegisteredIds: Map<string, string> | undefined;
  var __piStartingSessionCwds: Map<string, number> | undefined;
  /** The manager each start of a saved session builds on, until its wrapper registers. */
  var __piStartingManagers: Map<string, SessionManager> | undefined;
}

function getRegistry(): Map<string, AgentSessionWrapper> {
  if (!globalThis.__piSessions) {
    globalThis.__piSessions = new Map();
    const destroy = () => globalThis.__piSessions?.forEach((session) => session.destroy());
    const shutdown = () => {
      const sessions = Array.from(globalThis.__piSessions?.values() ?? []);
      void Promise.allSettled(sessions.map((session) => session.shutdown()));
    };
    // Node cannot await work from an exit handler; direct destruction starts
    // extension cleanup synchronously as a final best effort.
    process.once("exit", destroy);
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
  return globalThis.__piSessions;
}

function registerRpcWrapper(wrapper: AgentSessionWrapper): void {
  const registry = getRegistry();
  const sessionId = wrapper.sessionId;
  if (wrapper.sessionFile) {
    cacheSessionPath(sessionId, wrapper.sessionFile);
    // A history read can refill the preview while async startup is in progress.
    invalidateSessionManagerCache(wrapper.sessionFile);
  }
  // A closing wrapper reports itself dead while extensions shut down, so the
  // next request registers a replacement under the same id. Finishing later,
  // the closing wrapper must not unregister that replacement.
  wrapper.onDestroy(() => {
    if (registry.get(sessionId) === wrapper) registry.delete(sessionId);
  });
  // A wrapper registered before a hot reload still unregisters by id alone.
  const previous = registry.get(sessionId);
  if (previous && previous !== wrapper && typeof previous.onDestroy === "function") {
    previous.onDestroy(() => {});
  }
  recordSessionStart(sessionId);
  registry.set(sessionId, wrapper);
  wrapper.start();
  if (!wrapper.isChatOnly()) wrapper.beginExtensionBinding();
}

const SUBAGENT_CONTROLLER = createSubagentController({
  getSession: (sessionId) => getRegistry().get(sessionId),
  registerSession: (inner, options) => {
    const wrapper = new AgentSessionWrapper(inner, {
      ...(options?.exactSystemPrompt !== undefined
        ? { exactSystemPrompt: options.exactSystemPrompt }
        : {}),
      chatOnly: options?.chatOnly,
      suppressCompletionNotifications: true,
      onDirectTurnSettled: (aborted) => SUBAGENT_CONTROLLER.settleDirectTurn(inner.sessionId, aborted),
      ...(options?.mcpHost ? { mcpHost: options.mcpHost } : {}),
    });
    registerRpcWrapper(wrapper);
    return wrapper;
  },
  reopenSession: async (sessionId, sessionFile, options) =>
    (await startRpcSession(sessionId, sessionFile, undefined, {
      ...(options?.parentModelRuntime ? { parentModelRuntime: options.parentModelRuntime } : {}),
    })).session,
  resolveSessionPath,
  invalidateSessionList: invalidateSessionListCache,
  isBuiltInSubagentsEnabled,
});

export function getSubagentRun(sessionId: string) {
  return SUBAGENT_CONTROLLER.get(sessionId);
}

export function steerSubagent(sessionId: string, message: string) {
  return SUBAGENT_CONTROLLER.steer(sessionId, message);
}

export function abortSubagent(sessionId: string) {
  return SUBAGENT_CONTROLLER.abort(sessionId);
}

function getLocks(): Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> {
  if (!globalThis.__piStartLocks) globalThis.__piStartLocks = new Map();
  return globalThis.__piStartLocks;
}

// Bookkeeping for getRpcStartingSessionIds() only: a failure here must never fail a start.
function recordStartRegisteredId(startKey: string, realSessionId: string): void {
  try {
    if (startKey === realSessionId) return;
    if (!(globalThis.__piStartRegisteredIds instanceof Map)) globalThis.__piStartRegisteredIds = new Map();
    globalThis.__piStartRegisteredIds.set(startKey, realSessionId);
  } catch {
    // The panel counts this start as starting until its lock goes.
  }
}

function forgetStartRegisteredId(startKey: string): void {
  try {
    const registered = globalThis.__piStartRegisteredIds;
    if (registered instanceof Map) registered.delete(startKey);
  } catch {
    // Nothing reads a key whose lock is gone.
  }
}

const CLOSING_SESSION_WAIT_MARGIN_MS = 1_000;
const closingSessionWaits = new WeakMap<AgentSessionWrapper, { done: boolean; promise: Promise<void> }>();

/**
 * The wait for a wrapper of `sessionId` that is shutting down, or null when there is none
 * left to wait for. Until it is disposed the closing wrapper still owns the session: an
 * extension's session_shutdown may append to the file, which a replacement opened earlier
 * would branch away from, and dispose() releases provider resources (a Codex websocket) by
 * session id, which the replacement shares. The wait covers shutdown()'s two deadlines (the
 * binding, then session_shutdown) and is bounded itself, so a dispose that never returns
 * cannot keep the session from starting again. One wait per closing wrapper: its bound runs
 * from the first caller and later callers share it, so a shutdown that began before the
 * first caller asked can be overtaken.
 */
function closingRpcSessionWait(sessionId: string): Promise<void> | null {
  const closing = getRegistry().get(sessionId);
  // A wrapper from before a hot reload may lack waitUntilDisposed.
  if (!closing || closing.isAlive() || typeof closing.waitUntilDisposed !== "function") return null;
  let wait = closingSessionWaits.get(closing);
  if (!wait) {
    const entry = { done: false, promise: Promise.resolve() };
    // shutdown() bounds the binding wait and then the session_shutdown hooks, each by the deadline.
    entry.promise = closing.waitUntilDisposed(2 * SESSION_SHUTDOWN_DEADLINE_MS + CLOSING_SESSION_WAIT_MARGIN_MS)
      .then((disposed) => {
        if (!disposed) console.warn(`[pi-web] session ${sessionId} is still shutting down; starting it again anyway`);
      })
      .finally(() => { entry.done = true; });
    closingSessionWaits.set(closing, entry);
    wait = entry;
  }
  return wait.done ? null : wait.promise;
}

function getStartingSessionCwds(): Map<string, number> {
  if (!globalThis.__piStartingSessionCwds) globalThis.__piStartingSessionCwds = new Map();
  return globalThis.__piStartingSessionCwds;
}

function trackStartingSession(cwd: string): () => void {
  const startingCwds = getStartingSessionCwds();
  const key = realPathOrResolved(cwd);
  startingCwds.set(key, (startingCwds.get(key) ?? 0) + 1);
  return () => {
    const remaining = (startingCwds.get(key) ?? 1) - 1;
    if (remaining > 0) startingCwds.set(key, remaining);
    else startingCwds.delete(key);
  };
}

export function getRpcSession(sessionId: string): AgentSessionWrapper | undefined {
  return getRegistry().get(sessionId);
}

/**
 * The session's wrapper while it is alive, for reads that should come from its in-memory
 * `SessionManager` rather than the file. A closing wrapper is left out: its replacement may
 * already be reading the file.
 */
export function getLiveRpcSession(sessionId: string): AgentSessionWrapper | undefined {
  const rpc = getRpcSession(sessionId);
  return rpc?.isAlive() ? rpc : undefined;
}

function getStartingManagers(): Map<string, SessionManager> {
  if (!globalThis.__piStartingManagers) globalThis.__piStartingManagers = new Map();
  return globalThis.__piStartingManagers;
}

/**
 * The manager a start of this session is building its wrapper on. The page opens a session's
 * event stream (which starts it) before its forced read, so the read lands inside the start:
 * reading here spares a second parse of the file, which registration would only drop. Readers
 * take what they need synchronously, as from a live wrapper. Left out once the file has moved
 * past it, as `evictIfDiskAhead()` would drop the wrapper.
 */
export function getStartingSessionManager(sessionId: string): SessionManager | undefined {
  const sm = getStartingManagers().get(sessionId);
  if (!sm) return undefined;
  const diskLatestId = readLatestSessionEntryId(sm.getSessionFile());
  return !diskLatestId || sm.getEntry(diskLatestId) ? sm : undefined;
}

/**
 * The pi CLI and the page can hold the same session file. The page's reads come from the file
 * (GET /api/sessions/[id]), while a live wrapper keeps the leaf this process last appended
 * under: once the CLI pushes the session forward and quits, the wrapper is behind, and a
 * command sent through it would hang off that stale leaf, making the CLI's turns a dead
 * branch (the page then regresses to the point it last wrote, #2075). Drop it before a command
 * that writes, as a ?force=1 read does, so the start that follows opens the file to its end.
 * A read-only command appends nothing and keeps the wrapper it has.
 */
export function evictStaleRpcSession(sessionId: string, commandType: string): boolean {
  if (isReadOnlyCommand(commandType)) return false;
  return getLiveRpcSession(sessionId)?.evictIfDiskAhead() === true;
}

/**
 * Settings › General changed pi's global `steeringMode` or `followUpMode`: each open
 * session takes the values its own settings resolve now (a project's .pi/settings.json
 * still wins), as pi's TUI applies its /settings choice to the running session at once.
 * Queued messages stay queued; they go out by the new mode.
 */
export async function applyQueueModesToLiveSessions(): Promise<void> {
  await Promise.all(Array.from(getRegistry().values(), async (wrapper) => {
    if (!wrapper.isAlive()) return;
    const { settingsManager, agent } = wrapper.inner;
    try {
      await settingsManager.reload();
      agent.steeringMode = settingsManager.getSteeringMode();
      agent.followUpMode = settingsManager.getFollowUpMode();
    } catch {
      // Unreadable settings keep this session's mode until it reloads.
    }
  }));
}

/**
 * The sidebar's rename (#1388). A session a wrapper holds is renamed through
 * `AgentSession.setSessionName()`, as pi's `/name`, so the `session_info` entry hangs off the live
 * leaf and extensions get `session_info_changed`; appended to the file from outside, it was a dead
 * branch the running session never saw. Like the `set_session_name` command it does not wait for
 * session_start: handlers are registered at load, and a session_start that never settles (an
 * unanswered dialog) must not hold the rename. A start in flight is awaited (its `SessionManager`
 * has already read the file), as is a wrapper shutting down (its extensions may still append from
 * its leaf). With no wrapper and no start, `writeToDisk` runs synchronously right after that check,
 * so nothing can open the file between the two. Resolves what `writeToDisk` returns, or true.
 */
export async function renameRpcSession(sessionId: string, name: string, writeToDisk: () => boolean): Promise<boolean> {
  for (;;) {
    const wrapper = getRegistry().get(sessionId);
    if (wrapper?.isAlive()) {
      wrapper.inner.setSessionName(name);
      invalidateSessionListCache();
      return true;
    }
    const pending = getLocks().get(sessionId) ?? closingRpcSessionWait(sessionId);
    if (!pending) return writeToDisk();
    await pending.catch(() => undefined);
  }
}

export interface SetRpcSessionToolsResult {
  session: AgentSessionWrapper;
  sessionId: string;
  recreated: boolean;
}

/**
 * Persist a normal session's tool selection and rebuild when resource policy changes.
 * An undefined requestedToolNames returns the session to pi's configured defaults:
 * the pin is retracted and the session is rebuilt, because the loadout that
 * settings.json defaultTools resolves to is only known once pi builds the session.
 */
export async function setRpcSessionTools(
  sessionId: string,
  sessionFile: string | undefined,
  requestedToolNames: unknown,
): Promise<SetRpcSessionToolsResult> {
  const toolNames = requestedToolNames === undefined
    ? undefined
    : validateSessionToolSelection(requestedToolNames);
  const existing = getRpcSession(sessionId);

  if (!existing?.isAlive()) {
    if (!sessionFile) throw refusal("Session not found", 404);
    // A wrapper still closing, or a start already under way, owns the file: wait for it and
    // apply the selection to whatever it left, or a start that opened the file first would
    // come up without the selection while this call reported success.
    const pending = closingRpcSessionWait(sessionId) ?? getLocks().get(sessionId);
    if (pending) {
      await pending.catch(() => undefined);
      return setRpcSessionTools(sessionId, sessionFile, requestedToolNames);
    }
    if (!existsSync(sessionFile)) {
      invalidateSessionPathCache(sessionId);
      invalidateSessionListCache();
      throw refusal("Session not found", 404);
    }
    const manager = SessionManager.open(sessionFile, undefined);
    if (readSubagentSessionResources(manager.getEntries())) {
      throw refusal("Subagent tool selection is fixed by its profile", 409);
    }
    if (hasSideMetadata(manager.getEntries())) {
      throw refusal("Side chat tools are fixed when it is forked", 409);
    }
    if (toolNames === undefined) appendClearedSessionToolSelection(manager);
    else appendSessionToolSelection(manager, toolNames);
    invalidateSessionListCache();
    const started = await startRpcSession(sessionId, sessionFile, undefined);
    return { session: started.session, sessionId: started.realSessionId, recreated: false };
  }

  if (existing.isRunning()) throw refusal("Cannot change tools while the session is running", 409);
  if (readSubagentSessionResources(existing.inner.sessionManager.getEntries())) {
    throw refusal("Subagent tool selection is fixed by its profile", 409);
  }
  if (hasSideMetadata(existing.inner.sessionManager.getEntries())) {
    throw refusal("Side chat tools are fixed when it is forked", 409);
  }

  const hasCurrentResourcePolicy = typeof existing.isChatOnly === "function"
    && typeof existing.setActiveToolSelection === "function";
  const crossesChatOnlyBoundary = toolNames === undefined
    || !hasCurrentResourcePolicy
    || existing.isChatOnly() !== (toolNames.length === 0);
  if (toolNames === undefined) appendClearedSessionToolSelection(existing.inner.sessionManager);
  else appendSessionToolSelection(existing.inner.sessionManager, toolNames);
  invalidateSessionListCache();

  if (toolNames !== undefined && !crossesChatOnlyBoundary) {
    existing.setActiveToolSelection(toolNames);
    return { session: existing, sessionId, recreated: false };
  }

  const persistedFile = existing.sessionFile && existsSync(existing.sessionFile)
    ? existing.sessionFile
    : undefined;
  const sessionCwd = existing.cwd;
  // The deferred model it was about to switch to, while a session_start dialog held the switch
  // (#1678): the shutdown below ends that session_start without it. A wrapper from before a hot
  // reload may lack startupModel().
  const { model, thinkingLevel: currentThinkingLevel } = typeof existing.startupModel === "function"
    ? existing.startupModel()
    : { model: existing.inner.model, thinkingLevel: existing.inner.agent.state?.thinkingLevel };
  await existing.shutdown();

  if (persistedFile) {
    const started = await startRpcSession(sessionId, persistedFile, undefined);
    return { session: started.session, sessionId: started.realSessionId, recreated: true };
  }

  const started = await startRpcSession(`__recreate__${randomUUID()}`, "", sessionCwd, {
    ...(toolNames !== undefined ? { toolNames } : {}),
    ...(model ? { initialModel: { provider: model.provider, modelId: model.id } } : {}),
    allowInitialModelFallback: true,
    ...(isThinkingLevel(currentThinkingLevel)
      ? { thinkingLevel: currentThinkingLevel }
      : {}),
  });
  return { session: started.session, sessionId: started.realSessionId, recreated: true };
}

function runtimeMessageText(entry: SessionMessageEntry): string {
  // A `!` command and the summaries pi keeps as entries of their own carry no message text.
  if (!("content" in entry.message)) return "";
  const content = entry.message.content;
  if (typeof content === "string") return content;
  return content
    .map((block) => block.type === "text" ? block.text : "")
    .filter(Boolean)
    .join(" ");
}

/**
 * A live session's title for its pushes, as its sidebar row has it once the file is listed: `name`,
 * else the first user message with text (scanSessionFileInfo()), a skill expansion as its command.
 */
export function runtimeNotificationTitle(name: string | undefined, manager: Pick<SessionManager, "getEntries">): string | undefined {
  if (name) return sessionNotificationTitle({ name });
  for (const entry of manager.getEntries()) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const text = runtimeMessageText(entry);
    if (text.trim()) return sessionNotificationTitle({ firstMessage: catalogFirstMessage(text) });
  }
  return undefined;
}

function runtimeMessageActivityMs(entry: SessionMessageEntry): number | undefined {
  if (entry.message.role !== "user" && entry.message.role !== "assistant") return undefined;
  if (typeof entry.message.timestamp === "number") return entry.message.timestamp;
  const timestamp = new Date(entry.timestamp).getTime();
  return Number.isNaN(timestamp) ? undefined : timestamp;
}

/**
 * A subagent's status as the session list and viewer show it. Only this process can finish a
 * run, so a running wrapper or the live run map decides; a persisted `running` / `queued` with
 * neither was left by a process that stopped mid-run and reads as `interrupted`, as
 * `get_subagent_result` reports it. Applied per response, never to the cached scan.
 */
export function subagentDisplayStatus(sessionId: string, persisted: SubagentSessionStatus): SubagentSessionStatus {
  if (getRegistry().get(sessionId)?.isRunning()) return "running";
  return getLiveSubagentStatus(sessionId) ?? settleOrphanedSubagentStatus(persisted);
}

export function withSubagentDisplayStatus(sessions: SessionInfo[]): SessionInfo[] {
  return sessions.map((session) => {
    const relation = session.relation;
    if (relation?.kind !== "subagent") return session;
    const status = subagentDisplayStatus(session.id, relation.status);
    return status === relation.status ? session : { ...session, relation: { ...relation, status } };
  });
}

/**
 * A live wrapper's row, kept with what it was read from: the entry count, the leaf, the name, the
 * file and whether it exists, and the run. Reading a row copies and walks every entry, which on a
 * 60,000-entry session is milliseconds per wrapper and per list request.
 */
const runtimeRows = new WeakMap<object, { key: string; row: SessionInfo; prompted: boolean }>();

/**
 * Return live sessions that should be visible in the session list. Pi delays
 * the first JSONL flush until an assistant message exists, so an accepted new
 * prompt must temporarily be described from its in-memory SessionManager.
 * `listed`: ids whose row the caller already has from the persisted list, which
 * wins over a live one (mergeSessionLists()), so their entries are never read.
 */
export function getRpcSessionInfos(options: { includeTransient?: boolean; listed?: ReadonlySet<string> } = {}): SessionInfo[] {
  const sessions: SessionInfo[] = [];
  for (const session of getRegistry().values()) {
    if (typeof session.isAlive !== "function" || !session.isAlive()) continue;

    const manager = session.inner?.sessionManager;
    if (!manager) continue;
    const header = manager.getHeader();
    const id = header?.id ?? session.sessionId;
    if (options.listed?.has(id)) continue;
    const sessionFile = manager.getSessionFile() ?? session.sessionFile;
    const persisted = Boolean(sessionFile && existsSync(sessionFile));
    const running = session.isRunning();
    const key = [id, manager.getEntryCount(), manager.getLeafId(), manager.getSessionName(), sessionFile, persisted, running].join("\0");
    let cached = runtimeRows.get(manager);
    if (cached?.key !== key) {
      cached = { key, ...readRuntimeRow(session, manager, header, id, sessionFile, persisted, running) };
      runtimeRows.set(manager, cached);
    }

    // An ensure_session call creates an idle, empty runtime while the composer
    // loads commands. Do not leak it into history before a prompt is accepted.
    if (!persisted && !options.includeTransient && (!running || !cached.prompted)) continue;
    sessions.push(cached.row);
  }
  return sessions;
}

type RuntimeSessionManager = NonNullable<AgentSessionWrapper["inner"]>["sessionManager"];

function readRuntimeRow(
  session: AgentSessionWrapper,
  manager: RuntimeSessionManager,
  header: ReturnType<RuntimeSessionManager["getHeader"]>,
  id: string,
  sessionFile: string | undefined,
  persisted: boolean,
  running: boolean,
): { row: SessionInfo; prompted: boolean } {
  const entries = manager.getEntries();
  const messages = entries.filter((entry): entry is SessionMessageEntry => entry.type === "message");
  const firstUserMessage = messages.find((entry) => entry.message.role === "user" && !isBlankUserMessage(entry.message));
  const subagent = readSubagentRun(entries, id, sessionFile ?? "");
  const side = subagent ? null : readSideRelation(entries);

  const created = header?.timestamp
    ?? entries[0]?.timestamp
    ?? new Date().toISOString();
  const headerTimestamp = new Date(created).getTime();
  let lastActivityMs = Number.isNaN(headerTimestamp) ? Date.now() : headerTimestamp;
  for (const message of messages) {
    const activityMs = runtimeMessageActivityMs(message);
    if (activityMs !== undefined) lastActivityMs = Math.max(lastActivityMs, activityMs);
  }

  const row: SessionInfo = {
    path: sessionFile ?? "",
    id,
    cwd: header?.cwd ?? session.cwd,
    name: manager.getSessionName(),
    created,
    modified: new Date(lastActivityMs).toISOString(),
    messageCount: messages.length,
    firstMessage: catalogFirstMessage(firstUserMessage ? runtimeMessageText(firstUserMessage) || "(no messages)" : "(no messages)"),
    ...(subagent ? {
      parentSessionId: subagent.parentSessionId,
      relation: {
        kind: "subagent" as const,
        parentSessionId: subagent.parentSessionId,
        profile: subagent.profile,
        description: subagent.description,
        status: running ? "running" as const : subagent.status,
      },
    } : side ? {
      parentSessionId: side.parentSessionId,
      relation: { kind: "side" as const, ...side },
    } : {}),
    transient: !persisted,
  };
  return { row, prompted: Boolean(firstUserMessage) };
}

export function hasBusyRpcSessionForCwd(cwd: string): boolean {
  const targetCwd = realPathOrResolved(cwd);
  if (getStartingSessionCwds().has(targetCwd)) return true;
  return Array.from(getRegistry().values()).some(
    (session) => realPathOrResolved(session.cwd) === targetCwd && session.isRunning(),
  );
}

export async function destroyRpcSessionsForCwd(cwd: string): Promise<number> {
  const targetCwd = realPathOrResolved(cwd);
  const sessions = Array.from(getRegistry().values()).filter(
    (session) => realPathOrResolved(session.cwd) === targetCwd,
  );
  await Promise.all(sessions.map((session) => session.shutdown()));
  return sessions.length;
}

export function getRunningRpcSessionIds(): string[] {
  const ids = new Set<string>();
  for (const [sessionId, session] of getRegistry()) {
    if (session.isRunning()) ids.add(session.sessionId || sessionId);
  }
  return [...ids];
}

/**
 * The running sessions parked on an extension's dialog, a subset of
 * getRunningRpcSessionIds(): same poll, so the sidebar can tell a run that needs
 * a person from one that is still working.
 */
export function getAwaitingInputRpcSessionIds(): string[] {
  const ids = new Set<string>();
  for (const [sessionId, session] of getRegistry()) {
    if (session.isAwaitingInput()) ids.add(session.sessionId || sessionId);
  }
  return [...ids];
}

/** One registered wrapper as the debug panel reads it (lib/debug-snapshot.ts). */
export interface RpcSessionDebugEntry {
  snapshot: DebugWrapperSnapshot;
  /** Matches liveness providers registered by file; never sent to the browser. */
  sessionFile: string | null;
  /** The MCP host's state; read for the session the panel shows only. */
  readMcp(): DebugMcpHost | null;
}

type MaybeStaleWrapper = Partial<Pick<AgentSessionWrapper, "isAlive" | "isRunning" | "getDebugSnapshot" | "getMcpDebugSnapshot">>;

/** A wrapper built before a hot reload has no getDebugSnapshot(): only state and running are known. */
function staleWrapperSnapshot(sessionId: string, wrapper: MaybeStaleWrapper): DebugWrapperSnapshot {
  let alive = false;
  let running = false;
  try { alive = typeof wrapper.isAlive === "function" && wrapper.isAlive() === true; } catch { /* unknown: closing */ }
  try { running = typeof wrapper.isRunning === "function" && wrapper.isRunning() === true; } catch { /* unknown: idle */ }
  return {
    sessionId,
    state: alive ? "alive" : "closing",
    stale: true,
    subagent: false,
    chatOnly: false,
    createdAt: null,
    startedAt: null,
    closingAt: null,
    extensions: "none",
    run: {
      running,
      streaming: false,
      promptRunning: false,
      pendingPrompts: 0,
      bashRunning: false,
      compacting: false,
      retrying: false,
      queuedMessages: 0,
      waitingForMcp: false,
      runningTools: 0,
      mutatingCommands: 0,
      replacement: null,
    },
    idle: { timeoutMs: SESSION_IDLE_TIMEOUT_MS, nextCheckAt: null, lastResetAt: null, forcedByStop: false },
    awaitingInput: false,
    pendingUiRequests: 0,
    customUis: 0,
    eventListeners: 0,
    lastEvent: null,
    lastCommand: null,
  };
}

/**
 * Every registered wrapper, closing ones included, for the debug panel. Reads the registry
 * global itself (getRegistry() installs process handlers) and only reads each wrapper: one
 * that fails to describe itself is listed as stale rather than failing the rest.
 */
export function getRpcSessionDebugSnapshots(): RpcSessionDebugEntry[] {
  const registry = globalThis.__piSessions;
  if (!(registry instanceof Map)) return [];
  const entries: RpcSessionDebugEntry[] = [];
  for (const [key, session] of registry) {
    const wrapper = session as MaybeStaleWrapper & { readonly sessionFile?: unknown };
    let snapshot: DebugWrapperSnapshot;
    try {
      snapshot = typeof wrapper.getDebugSnapshot === "function"
        ? wrapper.getDebugSnapshot()
        : staleWrapperSnapshot(key, wrapper);
    } catch {
      snapshot = staleWrapperSnapshot(key, wrapper);
    }
    if (!snapshot.sessionId) snapshot = { ...snapshot, sessionId: key };
    let sessionFile: string | null = null;
    try {
      sessionFile = typeof wrapper.sessionFile === "string" && wrapper.sessionFile ? wrapper.sessionFile : null;
    } catch { /* matched by id only */ }
    entries.push({
      snapshot,
      sessionFile,
      readMcp: () => typeof wrapper.getMcpDebugSnapshot === "function" ? wrapper.getMcpDebugSnapshot() : null,
    });
  }
  return entries;
}

/** The start and close history of a session id; null when no wrapper was started for it. */
export function getRpcSessionLifecycle(sessionId: string): DebugSessionLifecycle | null {
  const lifecycle = readSessionLifecycles()?.get(sessionId);
  if (!lifecycle || typeof lifecycle.starts !== "number") return null;
  return {
    starts: lifecycle.starts,
    firstStartedAt: lifecycle.firstStartedAt,
    lastStartedAt: lifecycle.lastStartedAt,
    lastClosedAt: lifecycle.lastClosedAt ?? null,
  };
}

/**
 * The startRpcSession() calls under way with no alive wrapper yet: a lock outlives the
 * wrapper's registration while a deferred model is switched to. `__new__…` and
 * `__recreate__…` keys name a start whose id pi has not chosen yet; once its wrapper is
 * registered, the key is looked up under that id.
 */
export function getRpcStartingSessionIds(): string[] {
  const locks = globalThis.__piStartLocks;
  if (!(locks instanceof Map)) return [];
  const sessions = globalThis.__piSessions;
  const registered = globalThis.__piStartRegisteredIds;
  const ids: string[] = [];
  for (const key of locks.keys()) {
    const registeredId = registered instanceof Map ? registered.get(key) : undefined;
    const id = typeof registeredId === "string" && registeredId ? registeredId : key;
    const wrapper = sessions instanceof Map ? sessions.get(id) as MaybeStaleWrapper | undefined : undefined;
    let alive = false;
    try { alive = typeof wrapper?.isAlive === "function" && wrapper.isAlive() === true; } catch { /* starting */ }
    if (!alive) ids.push(key);
  }
  return ids;
}

export function getCompletionNotificationSuppressedRpcSessionIds(): string[] {
  const ids = new Set<string>();
  for (const [sessionId, session] of getRegistry()) {
    if (session.isRunning() && session.hasSuppressedCompletionNotifications()) {
      ids.add(session.sessionId || sessionId);
    }
  }
  return [...ids];
}

/** The model runtime of a subagent child's parent, while the parent's session is open here. */
function openParentModelRuntime(entries: readonly SessionEntry[]): ModelRuntime | undefined {
  const parentId = readSubagentParentSessionId(entries);
  const parent = parentId ? getRegistry().get(parentId) : undefined;
  return parent?.isAlive() ? parent.inner.modelRuntime as ModelRuntime : undefined;
}

/**
 * Get or create an AgentSession for the given session.
 * For new sessions (sessionFile === ""), pi generates its own id.
 * New sessions resolve enabledModels before construction so the initial model,
 * thinking pin, and SDK scopedModels share one settings snapshot.
 * Pass options.toolNames to pre-configure active tools (empty = all disabled).
 */

export async function startRpcSession(
  sessionId: string,
  sessionFile: string,
  cwd: string | undefined,
  options: RpcSessionStartOptions = {},
): Promise<{ session: AgentSessionWrapper; realSessionId: string }> {
  const { initialModel, allowInitialModelFallback, thinkingLevel } = options;
  const requestedToolNames = options.toolNames === undefined
    ? undefined
    : validateSessionToolSelection(options.toolNames);
  const registry = getRegistry();
  const locks = getLocks();

  const existing = registry.get(sessionId);
  if (existing?.isAlive()) return { session: existing, realSessionId: sessionId };

  const inflight = locks.get(sessionId);
  if (inflight) return inflight;

  const closingWait = closingRpcSessionWait(sessionId);
  if (closingWait) {
    // Concurrent starts share this lock, then the one start that follows it.
    const waiting: Promise<{ session: AgentSessionWrapper; realSessionId: string }> = closingWait.then(() => {
      if (locks.get(sessionId) === waiting) locks.delete(sessionId);
      return startRpcSession(sessionId, sessionFile, cwd, options);
    });
    locks.set(sessionId, waiting);
    return waiting;
  }

  let sessionManager: SessionManager;
  if (sessionFile) {
    // A shutdown hook can delete the file while this start waits for disposal.
    // SDK open() creates a fresh session for a missing path, so check after that wait.
    if (!existsSync(sessionFile)) {
      invalidateSessionPathCache(sessionId);
      invalidateSessionListCache();
      throw refusal("Session not found", 404);
    }
    // The page's read of the session usually parsed the file just now: write through that
    // manager rather than parse it again. The read cache gives it up either way.
    sessionManager = takeSessionManager(sessionFile) ?? SessionManager.open(sessionFile, undefined);
  } else {
    if (!cwd) throw new Error("cwd is required for a new session");
    sessionManager = SessionManager.create(cwd, undefined);
  }
  const sessionCwd = sessionManager.getCwd();
  const sessionEntries = sessionManager.getEntries();
  const hasPersistedSubagentSnapshot = sessionFile && hasSubagentResourceSnapshot(sessionEntries);
  const subagentResources = sessionFile
    ? readSubagentSessionResources(sessionEntries)
    : null;
  if (hasPersistedSubagentSnapshot && !subagentResources) {
    throw new Error("Invalid subagent resource snapshot");
  }
  // A child runs on its parent's model runtime, as at spawn (lib/subagent-runtime.ts): the
  // parent's model may come from a provider only the parent's extensions registered. A child
  // whose parent is not open (after a restart) builds its own, as any session does.
  const parentModelRuntime = subagentResources
    ? options.parentModelRuntime ?? openParentModelRuntime(sessionEntries)
    : undefined;
  const persistedToolNames = subagentResources
    ? undefined
    : readSessionToolSelection(sessionEntries);
  const pinnedToolNames = subagentResources?.tools ?? persistedToolNames ?? requestedToolNames;
  if (!subagentResources && persistedToolNames === undefined && requestedToolNames !== undefined) {
    appendSessionToolSelection(sessionManager, requestedToolNames);
  }
  const subagentLoadsResources = Boolean(
    subagentResources?.loadExtensions || subagentResources?.loadSkills || subagentResources?.codemode || subagentResources?.mcp,
  );
  const chatOnly = pinnedToolNames?.length === 0 && !subagentLoadsResources;
  // A side chat (ADR 0007) starts as a normal session, or as Chat only, with fewer tools.
  const isSideChat = hasSideMetadata(sessionEntries);
  if (isSideChat && !readSideRelation(sessionEntries)) throw new Error("Invalid side chat metadata");
  const sideChatTools = isSideChat && !chatOnly;
  const sideSystemMessages = sideChatTools
    ? sessionManager.getBranch().flatMap((entry) => (
        entry.type === "message" && entry.message.role === "system" ? [entry.message] : []
      ))
    : [];
  const selectedToolNames = sideChatTools
    ? sideRequestToolNames(pinnedToolNames, sideSystemMessages)
    : pinnedToolNames;
  const finishStartingSession = trackStartingSession(sessionCwd);
  const startingManagers = getStartingManagers();
  const forgetStartingManager = () => {
    if (startingManagers.get(sessionId) === sessionManager) startingManagers.delete(sessionId);
  };
  if (sessionFile) startingManagers.set(sessionId, sessionManager);
  const starting = (async () => {
    // Some extensions access the SDK's global theme even outside the terminal UI.
    if (!chatOnly) initTheme();
    const agentDir = getAgentDir();

    // Determine which tools to pass based on requested toolNames.
    // Since v0.68.0, session creation expects string[] tool names instead of Tool[] instances.
    // A subagent's tools come from its snapshot (subagentToolOptions() below).
    let toolsOption: string[] | undefined;
    if (!subagentResources && selectedToolNames !== undefined) {
      // toolNames === [] -> "all off" (an empty allow-list disables every tool).
      // Otherwise DO NOT pass a builtin-only allow-list: passing CODING_TOOL_NAMES
      // set allowedToolNames to coding builtins only, which filtered every
      // extension/package-provided tool (e.g. subagents, web access) out of the
      // tool registry — so they were unavailable in Pi Web sessions even though the
      // `pi` CLI keeps them. Leaving the allow-list unset lets the SDK register all
      // tools (and activate extension tools); we narrow the ACTIVE set below.
      toolsOption = selectedToolNames.length === 0 ? [] : undefined;
    }

    // Build services first so extension-registered providers are available
    // before the SDK restores the saved model from the session file.
    // Gate untrusted project extensions so opening a repository does not run
    // its .pi/extensions code automatically (see lib/project-trust.ts, #236).
    const trustReloadOptions = subagentResources
      ? subagentLoadsResources
        ? projectTrustReloadOptions(sessionCwd, agentDir)
        : undefined
      : chatOnly
        ? undefined
        : projectTrustReloadOptions(sessionCwd, agentDir);
    // Trusted only by the folder's decision, as `syncProjectTrust()` reads it: created trusted
    // by default, a session that resolves no trust on load (a subagent that loads no
    // resources, Chat only) read the project settings of a folder never trusted.
    const settingsManager = SettingsManager.create(sessionCwd, agentDir, {
      projectTrusted: getProjectTrustStatus(sessionCwd, agentDir).trusted,
    });
    // A side chat's allow-list is its parent's full tool list, so its request
    // matches the parent's and reuses the parent's prompt cache; what it may
    // run is cut to SIDE_TOOLS by the side tool policy extension below. Left
    // unset when the parent recorded no tools (older transcripts): pi's
    // default loadout then, which is what the parent ran.
    if (sideChatTools && selectedToolNames !== undefined && selectedToolNames.length > 0) {
      toolsOption = resolveShellTools(selectedToolNames, settingsManager.getDefaultTools());
    }
    // Chat-only sessions and subagents that replace Pi's prompt send an exact
    // system prompt. The prompt is resolved at prompt time through this inline
    // extension: it may read the session's context files, which exist only
    // after the session is created, so the getter is filled in below.
    const exactSystemPromptRef: { current?: () => string } = {};
    const exactSystemPromptExtension = createExactSystemPromptExtension(() => exactSystemPromptRef.current?.());
    // codemode, tool-search, and mcp, as the pi CLI loads them, and the host that decides
    // which MCP servers the session connects (ADR 0006).
    const builtins = subagentResources || chatOnly || sideChatTools
      ? undefined
      : await createPiWebBuiltinExtensions({ agentDir });
    // A side chat loads only `codemode`, where a normal session loads all three (ADR 0007).
    const sideBuiltins = sideChatTools ? await createSideChatBuiltinExtensions() : [];
    const subagentCodemode = subagentResources?.codemode
      ? await createSubagentCodemodeExtension({
          agentDir,
          cwd: sessionCwd,
          projectTrusted: () => settingsManager.isProjectTrusted(),
        })
      : undefined;
    const subagentMcp = subagentResources?.mcp
      ? await createSubagentMcpExtensions({
          agentDir,
          cwd: sessionCwd,
          projectTrusted: () => settingsManager.isProjectTrusted(),
          codemode: subagentResources.codemode === true,
        })
      : undefined;
    const subagentExactPrompt = subagentResources
      ? subagentResources.exactSystemPrompt
        ?? (chatOnly ? subagentResources.appendSystemPrompt[0] ?? "" : undefined)
      : undefined;
    const skillsBinding = subagentResources ? createSubagentSkillsBinding({
      loadSkills: subagentResources.loadSkills,
      skills: subagentResources.skills,
      exactSystemPrompt: subagentExactPrompt,
    }) : undefined;
    const subagentProjectCommandExtensions = subagentResources && !chatOnly
      ? createProjectCommandShellExtensions({
          cwd: sessionCwd,
          settings: settingsManager,
          tools: subagentResources.tools,
        })
      : [];
    const subagentExtensionFactories = [
      // A shared runtime has the provider already, from the parent's own load.
      ...(parentModelRuntime ? [] : [llamaCppExtension]),
      ...(subagentCodemode ? [subagentCodemode] : []),
      ...(subagentMcp && subagentResources
        ? [...subagentMcp.extensions, createSubagentMcpPolicyExtension(() => subagentResources)]
        : []),
      ...(skillsBinding?.loaderOptions.extensionFactories ?? []),
      ...subagentProjectCommandExtensions,
    ];
    const subagentBaseLoaderOptions = subagentResources
      ? subagentExtensionLoaderOptions(subagentResources, configuredPackageRoots(sessionCwd, agentDir, settingsManager))
      : undefined;
    const subagentExtensionsOverride = subagentBaseLoaderOptions && subagentProjectCommandExtensions.length > 0
      ? (base: Parameters<typeof preferUserProjectCommandExtensions>[0]) => preferUserProjectCommandExtensions(
          subagentBaseLoaderOptions.extensionsOverride ? subagentBaseLoaderOptions.extensionsOverride(base) : base,
        )
      : subagentBaseLoaderOptions?.extensionsOverride;
    const eventBus = createEventBus();
    const webPlugins = new WebPluginHost(eventBus);
    // Before any wrapper exists: an extension's footer reads the git branch as it is created.
    await prepareGitBranchSource();
    const services = await createAgentSessionServices({
      cwd: sessionCwd,
      agentDir,
      ...(parentModelRuntime ? { modelRuntime: parentModelRuntime } : {}),
      settingsManager,
      resourceLoaderOptions: {
        // The web plugin host hears this bus before any extension loads (ADR 0008).
        eventBus,
        ...(subagentResources
        ? {
            ...subagentBaseLoaderOptions,
            ...(subagentExtensionsOverride ? { extensionsOverride: subagentExtensionsOverride } : {}),
            ...skillsBinding!.loaderOptions,
            extensionFactories: subagentExtensionFactories,
            ...subagentPromptLoaderOptions({
              appendSystemPrompt: subagentResources.appendSystemPrompt,
              exactSystemPrompt: subagentExactPrompt,
            }),
          }
        : chatOnly
          ? { ...CHAT_ONLY_RESOURCE_LOADER_OPTIONS, extensionFactories: [exactSystemPromptExtension] }
        : {
            extensionFactories: [
              llamaCppExtension,
              ...(builtins?.extensions ?? sideBuiltins),
              createReadOnlyMcpPolicyExtension(),
              ...(sideChatTools
                ? [createSideChatToolPolicyExtension(resolveShellTools(
                    sideExecutableToolNames(pinnedToolNames, sideSystemMessages),
                    settingsManager.getDefaultTools(),
                  ))]
                : []),
              createProjectCommandBashExtension({
                cwd: sessionCwd,
                settings: settingsManager,
              }),
              createProjectCommandPowerShellExtension({ cwd: sessionCwd }),
              createSubagentExtension(
                SUBAGENT_CONTROLLER.extensionRuntime,
                () => listSubagentProfiles(sessionCwd),
                isBuiltInSubagentsEnabled,
              ),
              createRemoteExtension(),
            ],
            extensionsOverride: (base) => preferUserPowerShellExtension(
              preferUserBashExtension(preferPiWebSubagentExtension(base)),
            ),
          }),
      },
      ...(trustReloadOptions ? { resourceLoaderReloadOptions: trustReloadOptions } : {}),
    });
    if (subagentResources?.codemode
      && !services.resourceLoader.getExtensions().extensions.some((extension) => extension.tools.has("codemode"))) {
      throw new Error("Code mode is unavailable: builtin:codemode was not registered");
    }
    const enabledModels = services.settingsManager.getEnabledModels();
    const scope = await resolveVisibleModels(services.modelRuntime, enabledModels);
    // A provider an extension registers only at session_start (lib/deferred-provider-models.ts)
    // has no model in this runtime yet: build on the default, switch once extensions are bound.
    const deferredInitialModel = initialModel && !services.modelRuntime.getModel(initialModel.provider, initialModel.modelId)
      ? findDeferredModel(services.modelRuntime, initialModel.provider, initialModel.modelId)
      : undefined;
    // Chat only loads no extensions, so that switch never comes: refuse the model the browser chose.
    if (chatOnly && deferredInitialModel && !allowInitialModelFallback) {
      throw chatOnlyExtensionModelError(deferredInitialModel.provider, deferredInitialModel.id);
    }
    // A model outside `enabledModels` is a valid explicit choice, as pi's --model with --models.
    const availableModels = await services.modelRuntime.getAvailable();
    const effectiveInitialModel = initialModel && !deferredInitialModel && (
      !allowInitialModelFallback
      || availableModels.some((model) => model.provider === initialModel.provider && model.id === initialModel.modelId)
    )
      ? initialModel
      : undefined;
    const defaultProvider = services.settingsManager.getDefaultProvider();
    const defaultModelId = services.settingsManager.getDefaultModel();
    const defaultModel = defaultProvider && defaultModelId
      ? { provider: defaultProvider, modelId: defaultModelId }
      : undefined;
    const branch = sessionManager.getBranch();
    // System messages carry the prompt and tool loadout, not a conversation.
    const hasExistingMessages = branch.some((entry) => entry.type === "message" && entry.message.role !== "system");
    const savedModel = hasExistingMessages
      ? getLatestModelChange(branch)
      : null;
    const restoredModel = savedModel
      ? services.modelRuntime.getModel(savedModel.provider, savedModel.modelId)
      : undefined;
    const initial = hasExistingMessages ? null : selectInitialModelScope(scope, {
        ...(effectiveInitialModel ? { requestedModel: effectiveInitialModel } : {}),
        ...(defaultModel ? { defaultModel } : {}),
        ...(thinkingLevel ? { thinkingLevel } : {}),
        availableModels,
      });
    const startupModel = restoredModel && services.modelRuntime.hasConfiguredAuth(restoredModel.provider)
      ? restoredModel
      : initial?.model;
    // A registered default the session starts on is in scope with deferred models counted too
    // (globs and exact entries only gain matches), unless the scope fell back to every model.
    const startsOnDefault = Boolean(initial?.model && defaultModel
      && initial.model.provider === defaultModel.provider && initial.model.id === defaultModel.modelId
      && (scope.scopedModels.length > 0 || !enabledModels?.some((pattern) => pattern.trim())));
    // pi's pick with deferred providers counted in, as /api/models shows it (#1240): a deferred
    // model asked for gets its enabledModels pin; with no usable model asked for, the browser shows
    // that pick and sends none, so a deferred pick is switched to as well.
    const deferredStartup = !hasExistingMessages && !chatOnly && (deferredInitialModel || (!effectiveInitialModel && !startsOnDefault))
      ? await findDeferredStartupModel(services.modelRuntime, enabledModels, deferredInitialModel
        ? { requestedModel: { provider: deferredInitialModel.provider, modelId: deferredInitialModel.id } }
        : defaultModel ? { defaultModel } : {})
      : undefined;
    const deferredModel = hasExistingMessages
      ? savedModel && !restoredModel
        ? findDeferredModel(services.modelRuntime, savedModel.provider, savedModel.modelId)
        : undefined
      : deferredInitialModel ?? deferredStartup?.model;
    // set_model applies the model's modelThinkingLevels entry, else defaultThinkingLevel, else keeps
    // the current level: the stand-in model's (clamped, or its own pin). Apply what pi's
    // createAgentSession gives this model at startup instead: a resumed session's last saved level,
    // else the default; a new one's requested level, else the model's enabledModels pin, its
    // modelThinkingLevels entry, else the default.
    const deferredThinkingLevel = !deferredModel
      ? undefined
      : hasExistingMessages
        ? (branch.findLast((entry) => entry.type === "thinking_level_change")?.thinkingLevel as ThinkingLevel | undefined)
          ?? services.settingsManager.getDefaultThinkingLevel()
          ?? SDK_DEFAULT_THINKING_LEVEL
        : thinkingLevel
          ?? deferredStartup?.thinkingLevelPin
          ?? services.settingsManager.getModelThinkingLevel(deferredModel.provider, deferredModel.id)
          ?? services.settingsManager.getDefaultThinkingLevel()
          ?? SDK_DEFAULT_THINKING_LEVEL;
    // The extension's model a Chat-only session wanted (saved, chosen or default); a prompt names
    // it when the session ended up with no model at all.
    const chatOnlyExtensionModel = chatOnly
      ? deferredModel ?? (!hasExistingMessages && defaultProvider && defaultModelId
        ? findDeferredModel(services.modelRuntime, defaultProvider, defaultModelId)
        : undefined)
      : undefined;
    const { session: inner, modelFallbackMessage } = await createAgentSessionFromServices({
      services,
      sessionManager,
      ...(startupModel ? { model: startupModel } : {}),
      ...(initial?.thinkingLevel ? { thinkingLevel: initial.thinkingLevel } : {}),
      ...(scope.scopedModels.length > 0 ? { scopedModels: [...scope.scopedModels] } : {}),
      ...(subagentResources
        ? subagentToolOptions(subagentResources)
        : toolsOption !== undefined ? { tools: toolsOption } : {}),
    });

    // A pinned selection replaces only the coding tools of the SDK's initial loadout, which
    // already holds the extension tools pi activates on registration and whatever
    // `defaultTools` names (such as `+codemode`), so installed extensions stay usable in
    // Pi Web just like in the `pi` CLI.
    if (!subagentResources && !chatOnly) {
      const initialToolNames = inner.getActiveToolNames();
      inner.setActiveToolsByName(
        resolveActiveToolNames(inner, selectedToolNames ?? initialToolNames, initialToolNames),
      );
    }

    skillsBinding?.setActiveToolsGetter(() => inner.getActiveToolNames());
    const exactSystemPrompt = subagentResources
      ? skillsBinding!.getExactSystemPrompt
      : chatOnly
        ? () => contextFilesSystemPrompt(inner.resourceLoader.getAgentsFiles().agentsFiles)
        : undefined;
    exactSystemPromptRef.current = exactSystemPrompt;
    const mcpHost = builtins?.mcpHost ?? subagentMcp?.mcpHost;
    const startupIssues = collectStartupIssues({
      diagnostics: services.diagnostics,
      modelsJsonError: services.modelRuntime.getError(),
      extensions: services.resourceLoader.getExtensions(),
    });
    for (const issue of startupIssues) console.warn(`[pi-web] session ${inner.sessionId}: ${issue.message}`);
    // pi's "Could not restore model X. Using Y" holds unless the deferred switch below reaches X.
    // Without any model (pi's placeholder) its text sends to /login, a TUI command, and the model
    // picker already says "No models".
    const builtOnModel = inner.model && services.modelRuntime.getModel(inner.model.provider, inner.model.id);
    const restoreFallback = builtOnModel ? modelFallbackMessage : undefined;
    let restoreFallbackReported = false;
    const reportRestoreFallback = () => {
      if (!restoreFallback || restoreFallbackReported) return;
      restoreFallbackReported = true;
      console.warn(`[pi-web] session ${inner.sessionId}: ${restoreFallback}`);
      wrapper.addStartupIssue({ type: "warning", message: restoreFallback });
    };
    // Inside the binding, not after it: a session_start dialog may hold the binding until the page
    // shows it, which it can only once the start has answered (#1678).
    const switchToDeferredModel = deferredModel && !chatOnly
      ? async () => {
        // A model picked while session_start ran stands.
        const target = wrapper.pendingStartupModel();
        if (!target) return;
        let restored = false;
        try {
          await wrapper.send({ type: "set_model", provider: target.provider, modelId: target.id });
          restored = true;
          if (target.thinkingLevel) await wrapper.send({ type: "set_thinking_level", level: target.thinkingLevel });
        } catch (error) {
          console.error(`[pi-web] could not switch to ${target.provider}/${target.id}:`, error instanceof Error ? error.message : error);
        }
        if (!restored) reportRestoreFallback();
      }
      : undefined;
    const wrapper = new AgentSessionWrapper(inner, {
      webPlugins,
      rememberWebCards: !chatOnly && !subagentResources && !isSideChat,
      exactSystemPrompt,
      chatOnly,
      onAgentRunComplete: (completedSessionId, sessionName, failed) => {
        void notifySessionComplete(completedSessionId, runtimeNotificationTitle(sessionName, inner.sessionManager), failed).catch((error) => {
          console.error("[pi-web] failed to send completion push:", error instanceof Error ? error.message : error);
        });
      },
      onAwaitingInput: (waitingSessionId, sessionName, requestId, message) => {
        void notifySessionWaiting(waitingSessionId, runtimeNotificationTitle(sessionName, inner.sessionManager), requestId, message).catch((error) => {
          console.error("[pi-web] failed to send waiting push:", error instanceof Error ? error.message : error);
        });
      },
      suppressCompletionNotifications: Boolean(subagentResources) || isSideChat,
      ...(subagentResources
        ? { onDirectTurnSettled: (aborted: boolean) => SUBAGENT_CONTROLLER.settleDirectTurn(inner.sessionId, aborted) }
        : {}),
      ...(mcpHost ? { mcpHost } : {}),
      ...(chatOnlyExtensionModel ? { chatOnlyExtensionModel } : {}),
      sideChat: isSideChat,
      // An extension command's ctx.newSession(): a session of its own, started as any other (#2155).
      ...(subagentResources || isSideChat || chatOnly
        ? {}
        : {
          startNewSession: async (newSessionId: string, newSessionFile: string, newOptions: RpcSessionStartOptions) =>
            (await startRpcSession(newSessionId, newSessionFile, undefined, newOptions)).session,
        }),
      // A subagent's or side chat's tab would say again what its parent's page said.
      ...(subagentResources || isSideChat ? {} : { startupIssues: limitStartupNotices(startupIssues) }),
      ...(switchToDeferredModel && deferredModel
        ? {
          afterSessionStart: switchToDeferredModel,
          deferredStartupModel: { provider: deferredModel.provider, id: deferredModel.id, thinkingLevel: deferredThinkingLevel },
        }
        : {}),
    });
    const realSessionId = inner.sessionId as string;
    rememberRemoteSessionWorkspace(realSessionId, sessionCwd);
    forgetStartingManager();
    registerRpcWrapper(wrapper);
    recordStartRegisteredId(sessionId, realSessionId);

    if (!switchToDeferredModel) reportRestoreFallback();
    if (!chatOnly) {
      // The start answers with the deferred model switched to, unless session_start waits on a dialog.
      if (switchToDeferredModel) await wrapper.waitForStateRead().catch(() => undefined);
      // Bound extensions may have registered providers a later model listing will not see. A
      // binding that failed never switched to the deferred model.
      void wrapper.waitUntilReady()
        .then(() => rememberProviderModels(inner.modelRuntime as ModelRuntime))
        .catch(() => reportRestoreFallback());
    }

    return { session: wrapper, realSessionId };
  })().finally(() => {
    forgetStartingManager();
    locks.delete(sessionId);
    forgetStartRegisteredId(sessionId);
    finishStartingSession();
  });

  locks.set(sessionId, starting);
  return starting;
}
