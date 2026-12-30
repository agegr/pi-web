import type { AgentMessage, AgentUsage, SessionContext, SessionEntry, SessionMessageEntry } from "./types";
import { foldSessionEntries, type FoldableSession } from "./session-entry-fold";

export interface SessionFileStats {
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
}

/** Most session ids one POST /api/sessions/stats takes; the agent switcher sends a larger family in batches. */
export const MAX_SESSION_STATS_IDS = 200;
/** Sessions the stats route reads before it yields the event loop to other requests. */
export const SESSION_STATS_BATCH_SIZE = 20;

/** One session's totals for the agent switcher (POST /api/sessions/stats). */
export interface SessionUsageSummary {
  tokens: SessionFileStats["tokens"];
  cost: number;
  toolCalls: number;
  /** Estimated active time across all entries, as the stats popover shows it. */
  totalActiveMs: number;
  /** Recorded settings of this session's active branch, not its profile defaults. */
  model?: SessionContext["model"];
  thinkingLevel?: string;
}

function emptyStats(): SessionFileStats {
  return {
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
  };
}

function addUsage(stats: SessionFileStats, usage?: AgentUsage): void {
  if (!usage) return;
  stats.tokens.input += usage.input ?? 0;
  stats.tokens.output += usage.output ?? 0;
  stats.tokens.cacheRead += usage.cacheRead ?? 0;
  stats.tokens.cacheWrite += usage.cacheWrite ?? 0;
  stats.cost += usage.cost?.total ?? 0;
}

/** A session file's message as pi stores it, or one the page shows. */
function addMessage(stats: SessionFileStats, message: SessionMessageEntry["message"] | AgentMessage): void {
  // Like the SDK, every message entry counts toward the total, including the
  // transcript system messages that hold the prompt and tool loadout.
  stats.totalMessages += 1;
  if (message.role === "user") {
    stats.userMessages += 1;
  } else if (message.role === "toolResult") {
    stats.toolResults += 1;
    addUsage(stats, message.usage);
  } else if (message.role === "assistant") {
    stats.assistantMessages += 1;
    if (Array.isArray(message.content)) {
      stats.toolCalls += message.content.filter((c) => c.type === "toolCall").length;
    }
    addUsage(stats, message.usage);
  }
}

function finishStats(stats: SessionFileStats): SessionFileStats {
  stats.tokens.total = stats.tokens.input + stats.tokens.output + stats.tokens.cacheRead + stats.tokens.cacheWrite;
  return stats;
}

function computeMessageStats(messages: AgentMessage[]): SessionFileStats {
  const stats = emptyStats();
  for (const message of messages) {
    if (message.role !== "custom") addMessage(stats, message);
  }
  return finishStats(stats);
}

export function mergeSessionStats(
  fileStats: SessionFileStats | undefined,
  loadedMessages: AgentMessage[],
  currentMessages: AgentMessage[],
): SessionFileStats {
  const current = computeMessageStats(currentMessages);
  if (!fileStats) return current;

  const loaded = computeMessageStats(loadedMessages);
  const delta = (now: number, before: number) => Math.max(0, now - before);
  const tokens = {
    input: fileStats.tokens.input + delta(current.tokens.input, loaded.tokens.input),
    output: fileStats.tokens.output + delta(current.tokens.output, loaded.tokens.output),
    cacheRead: fileStats.tokens.cacheRead + delta(current.tokens.cacheRead, loaded.tokens.cacheRead),
    cacheWrite: fileStats.tokens.cacheWrite + delta(current.tokens.cacheWrite, loaded.tokens.cacheWrite),
    total: 0,
  };
  tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  return {
    userMessages: fileStats.userMessages + delta(current.userMessages, loaded.userMessages),
    assistantMessages: fileStats.assistantMessages + delta(current.assistantMessages, loaded.assistantMessages),
    toolCalls: fileStats.toolCalls + delta(current.toolCalls, loaded.toolCalls),
    toolResults: fileStats.toolResults + delta(current.toolResults, loaded.toolResults),
    totalMessages: fileStats.totalMessages + delta(current.totalMessages, loaded.totalMessages),
    tokens,
    cost: fileStats.cost + delta(current.cost, loaded.cost),
  };
}

/**
 * Aggregate usage across ALL entries in a session file.
 *
 * Mirrors the SDK's `AgentSession.getSessionStats()`: besides assistant
 * (and tool-result) messages, this also counts usage recorded on compaction,
 * branch-summary and `usage` entries (prompt-cache warming, which is billed
 * but never enters model context). Compaction only appends a summary entry — the
 * summarized history stays in the file — so these totals grow monotonically
 * for the life of the session. Totals computed over the active context alone
 * (the compaction-aware message list) shrink whenever old history is
 * summarized away, which is what made the UI token/cost counters appear to be
 * reset after compaction.
 */
export function computeSessionStats(entries: readonly SessionEntry[]): SessionFileStats {
  const stats = emptyStats();
  for (const entry of entries) addEntry(stats, entry);
  return finishStats(stats);
}

function addEntry(stats: SessionFileStats, entry: SessionEntry): void {
  if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") {
    addUsage(stats, entry.usage);
    return;
  }
  if (entry.type === "message") addMessage(stats, entry.message);
}

const statsBySession = new WeakMap<object, { count: number; last: SessionEntry | undefined; state: SessionFileStats }>();

/**
 * `computeSessionStats()` over a live manager (after `createdAt` for side chats), carried
 * on over the entries appended since the last read (`foldSessionEntries()`).
 * A copy: the running totals are the cache's.
 */
export function computeLiveSessionStats(manager: FoldableSession<SessionEntry>, createdAt?: string): SessionFileStats {
  const stats = foldSessionEntries(manager, statsBySession, emptyStats, (stats, entry) => {
    if (!createdAt || (entry.timestamp ?? "") > createdAt) addEntry(stats, entry);
  }, createdAt);
  return finishStats({ ...stats, tokens: { ...stats.tokens } });
}
