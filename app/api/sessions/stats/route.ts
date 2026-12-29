import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { getSessionSettings, peekSessionManager, resolveSessionPath, sessionFileFingerprint } from "@/lib/session-reader";
import { computeLiveSessionStats, computeSessionStats, MAX_SESSION_STATS_IDS, SESSION_STATS_BATCH_SIZE, type SessionUsageSummary } from "@/lib/session-stats";
import { computeLiveSessionTotalActiveMs, computeSessionTotalActiveMs } from "@/lib/session-timing";
import { memoBySessionState } from "@/lib/session-entry-fold";
import { sessionPathKey } from "@/lib/session-path";
import { sideOwnEntries } from "@/lib/side-session";
import { NO_STORE, readSessionIdsRequest } from "@/lib/session-ids-request";

export const dynamic = "force-dynamic";

// The agent switcher's per-agent usage: the totals the stats popover shows,
// for the main session and each subagent at once. Reads like
// GET /api/sessions/[id] (a live wrapper's entries, else the file) and never
// starts an AgentSession. The switcher polls this while an agent runs, so no
// poll may cost in proportion to a session's history: a settled file's
// summary is kept while its fingerprint holds (one stat per poll), and a live
// wrapper's is carried on over the entries appended since.

type SessionManagerLike = ReturnType<typeof peekSessionManager>;

const liveSummaries = new WeakMap<object, { key: readonly unknown[]; value: SessionUsageSummary }>();

/** Settled files' summaries by path, while the file's fingerprint holds; oldest dropped first. */
const fileSummaries = new Map<string, { fingerprint: string; summary: SessionUsageSummary }>();
const MAX_FILE_SUMMARIES = 2 * MAX_SESSION_STATS_IDS;

function summarize(sm: SessionManagerLike): SessionUsageSummary {
  const entries = sm.getEntries();
  // A side chat counts only its own entries; any other session folds all of
  // them per manager, so a running agent's next poll reads only its new ones.
  const ownEntries = sideOwnEntries(entries);
  const own = ownEntries === entries;
  const stats = own ? computeLiveSessionStats(sm) : computeSessionStats(ownEntries);
  return {
    tokens: stats.tokens,
    cost: stats.cost,
    toolCalls: stats.toolCalls,
    totalActiveMs: own ? computeLiveSessionTotalActiveMs(sm) : computeSessionTotalActiveMs(ownEntries),
    ...getSessionSettings(entries, sm.getLeafId(), (entryId) => sm.getEntry(entryId)),
  };
}

function readFileSummary(path: string): SessionUsageSummary | null {
  const key = sessionPathKey(path);
  // Taken before the read: a write in between leaves an older fingerprint, which costs one more read.
  const fingerprint = sessionFileFingerprint(path);
  if (fingerprint === null) return null;
  const cached = fileSummaries.get(key);
  fileSummaries.delete(key);
  if (cached?.fingerprint === fingerprint) {
    fileSummaries.set(key, cached);
    return cached.summary;
  }
  // Not through openSessionManager(): a family of settled children would churn the shared cache.
  const summary = summarize(peekSessionManager(path));
  fileSummaries.set(key, { fingerprint, summary });
  if (fileSummaries.size > MAX_FILE_SUMMARIES) fileSummaries.delete(fileSummaries.keys().next().value!);
  return summary;
}

async function readSummary(id: string): Promise<SessionUsageSummary | null> {
  const rpc = getRpcSession(id);
  if (rpc?.isAlive()) {
    const sm = rpc.inner.sessionManager as SessionManagerLike;
    return memoBySessionState(sm, liveSummaries, [], () => summarize(sm));
  }
  const path = await resolveSessionPath(id);
  return path ? readFileSummary(path) : null;
}

// POST /api/sessions/stats - body { ids: string[] } (at most MAX_SESSION_STATS_IDS).
// Answers { stats: { [id]: SessionUsageSummary } }; an id not found is left out.
// Long requests yield between SESSION_STATS_BATCH_SIZE groups so other routes can run.
export async function POST(req: Request) {
  const ids = await readSessionIdsRequest(req, MAX_SESSION_STATS_IDS);
  if (ids instanceof Response) return ids;

  const stats: Record<string, SessionUsageSummary> = {};
  const uniqueIds = [...new Set(ids)];
  for (const [index, id] of uniqueIds.entries()) {
    try {
      const summary = await readSummary(id);
      if (summary) stats[id] = summary;
    } catch {
      // Malformed or concurrently removed session: leave it out.
    }
    if ((index + 1) % SESSION_STATS_BATCH_SIZE === 0 && index + 1 < uniqueIds.length) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  return NextResponse.json({ stats }, { headers: NO_STORE });
}
