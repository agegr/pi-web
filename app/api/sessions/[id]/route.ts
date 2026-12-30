import { NextResponse } from "next/server";
import { existsSync, statSync } from "fs";
import {
  attachSessionProjectInfo,
  openSessionManager,
  resolveSessionPath,
  resolveSessionIdByPath,
  invalidateSessionListCache,
  invalidateSessionManagerCache,
  buildSessionContext,
  catalogFirstMessage,
} from "@/lib/session-reader";
import { getLiveRpcSession, getStartingSessionManager, renameRpcSession, subagentDisplayStatus } from "@/lib/rpc-manager";
import { isBlankUserMessage } from "@/lib/message-display";
import { projectTreeForResponse, toSummaryTree } from "@/lib/project-tree";
import { readEntryLabels } from "@/lib/entry-labels";
import { computeLiveSessionTotalActiveMs, computeSessionTotalActiveMs } from "@/lib/session-timing";
import { computeLiveSessionStats, computeSessionStats } from "@/lib/session-stats";
import { memoBySessionState } from "@/lib/session-entry-fold";
import { startServerPerf } from "@/lib/perf";
import { computeSessionRevision } from "@/lib/session-revision";
import { readSubagentRun, readSubagentSessionResources } from "@/lib/subagents";
import { readSideRelation, sideOwnEntries } from "@/lib/side-session";
import { readSessionToolSelection } from "@/lib/session-tool-selection";
import { deleteSessions } from "@/lib/session-delete";
import { attachTranscriptNotices, readSessionTranscriptNoticesOf } from "@/lib/transcript-notices-server";

const treeBySession = new WeakMap<object, { key: readonly unknown[]; value: { tree: unknown; labels: ReturnType<typeof readEntryLabels> } }>();

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const perf = startServerPerf("GET /api/sessions/[id]");
  try {
    perf?.span("resolve");
    const searchParams = new URL(req.url).searchParams;
    const force = searchParams.get("force") === "1";

    // A live wrapper only reflects the appends pi-web itself made. When another
    // pi process (the TUI) writes the same session file, the in-memory index
    // stays stale. Only probe on ?force=1 (session mount / page refresh): two
    // processes writing one JSONL is unsupported, so post-turn reads must not
    // scan disk. Eviction is idle-only; mid-run the wrapper owns the write path.
    let liveWrapper = getLiveRpcSession(id);
    let wrapperRebuilt = false;
    if (force && liveWrapper?.evictIfDiskAhead()) {
      wrapperRebuilt = true;
      liveWrapper = undefined;
    }
    const liveRpc = liveWrapper;
    // Taken before any await: the start may register its wrapper meanwhile.
    const startingSm = liveRpc ? undefined : getStartingSessionManager(id);
    const resolvedPath = liveRpc || startingSm ? null : await resolveSessionPath(id);
    if (!liveRpc && !startingSm && !resolvedPath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const sm = liveRpc?.inner.sessionManager ?? startingSm ?? openSessionManager(resolvedPath!);
    perf?.span("open");
    const filePath = liveRpc?.sessionFile || sm.getSessionFile() || resolvedPath || "";
    const entries = sm.getEntries();
    const leafId = sm.getLeafId();
    const getEntry = (entryId: string) => sm.getEntry(entryId);
    const summaryTree = searchParams.get("tree") === "summary";
    // pi's notices.* (#1265): cache, cost and provider notices on the messages they follow.
    const transcriptNotices = readSessionTranscriptNoticesOf(sm, entries, liveRpc?.inner.modelRuntime);
    // Opaque freshness token for the session view cache. Derived from the
    // disk fingerprint and the actual read source; null tells the client the
    // snapshot is unstable and must not be cached as fresh.
    const latestEntry = entries[entries.length - 1] as { id?: string } | undefined;
    const snapshotRevision = computeSessionRevision({
      filePath,
      // The notices switch changes the messages without touching the file.
      sourceId: `${liveRpc ? `runtime:${String(liveRpc.inner.sessionId)}` : "disk"}${transcriptNotices ? "+notices" : ""}`,
      entryCount: entries.length,
      latestEntryId: typeof latestEntry?.id === "string" ? latestEntry.id : null,
      leafId: leafId ?? null,
    });
    const readToolNames = () => readSubagentSessionResources(entries)?.tools ?? readSessionToolSelection(entries);
    // The page has this very state on screen (a prefetch, its view cache): not sent a second time.
    if (snapshotRevision && !wrapperRebuilt && searchParams.get("known") === snapshotRevision) {
      const toolNames = readToolNames();
      const answer = NextResponse.json({ sessionId: id, unchanged: true, filePath, leafId, snapshotRevision, ...(toolNames !== undefined ? { toolNames } : {}) });
      return perf?.attach(answer) ?? answer;
    }
    // Every entry goes into these, so they are kept per state of the session: a repeated read
    // (another tab, a prefetch, a revalidation) builds neither again.
    const { tree, labels } = memoBySessionState(sm, treeBySession, [summaryTree], () => {
      // Beside the tree, not in it: the projection folds an entry into its chain, and the summary keeps no labels.
      const labels = readEntryLabels(entries, (entryId) => sm.getLabel(entryId));
      const projected = projectTreeForResponse(sm.getTree());
      return {
        labels,
        tree: summaryTree
          ? toSummaryTree(projected, { keepEntryId: (entryId) => entryId === leafId || Boolean(labels?.[entryId]) })
          : projected,
      };
    });
    perf?.span("tree");
    const deferThinking = searchParams.has("deferThinking");
    const deferToolResultImages = searchParams.has("deferMedia");
    const rawTail = Number(searchParams.get("tail"));
    const tail = Number.isFinite(rawTail) && rawTail > 0 ? Math.min(rawTail, 1000) : 50;
    const context = attachTranscriptNotices(buildSessionContext(entries, leafId, {
      deferThinking,
      deferToolResultImages,
      deferUploads: searchParams.get("deferUploads") === "1",
      tail,
      sessionId: id,
      getEntry,
    }), transcriptNotices);
    perf?.span("context");
    // A side chat counts only its own entries; any other session all of them, folded per manager
    // so a read after a run reads only the entries it appended.
    const ownEntries = sideOwnEntries(entries);
    const totalActiveMs = ownEntries === entries ? computeLiveSessionTotalActiveMs(sm) : computeSessionTotalActiveMs(ownEntries);
    // Cumulative usage over ALL entries, including history compacted away —
    // the same aggregation the SDK's getSessionStats() uses. Lets the client
    // keep monotonic token/cost counters across compaction and page reloads.
    const stats = ownEntries === entries ? computeLiveSessionStats(sm) : computeSessionStats(ownEntries);
    perf?.span("stats");
    const sessionName = sm.getSessionName();
    const firstUserEntry = entries.find((entry) => entry.type === "message" && entry.message.role === "user" && !isBlankUserMessage(entry.message));
    const firstUserMessage = firstUserEntry?.type === "message" ? firstUserEntry.message : undefined;

    const header = sm.getHeader();
    let modified = header?.timestamp ?? new Date().toISOString();
    try { modified = statSync(filePath).mtime.toISOString(); } catch { /* use header timestamp */ }
    const parentSessionId = header?.parentSession
      ? await resolveSessionIdByPath(header.parentSession)
      : undefined;
    const subagent = header
      ? readSubagentRun(entries, header.id, filePath)
      : null;
    const side = !subagent && header ? readSideRelation(entries) : null;
    const toolNames = readToolNames();
    const info = header ? (await attachSessionProjectInfo([{
      path: filePath,
      id: header.id,
      cwd: header.cwd ?? "",
      name: sessionName,
      created: header.timestamp,
      modified,
      messageCount: stats.totalMessages,
      // A title, as in the session list: a pasted first prompt would go out whole with every read.
      firstMessage: catalogFirstMessage(firstUserMessage
        ? (() => {
            const c = (firstUserMessage as { content: unknown }).content;
            return typeof c === "string" ? c : (Array.isArray(c) ? (c.find((b: { type: string }) => b.type === "text") as { text: string } | undefined)?.text ?? "" : "") || "(no messages)";
          })()
        : "(no messages)"),
      parentSessionId,
      ...(subagent
        ? { relation: { kind: "subagent" as const, parentSessionId: subagent.parentSessionId, profile: subagent.profile, description: subagent.description, status: subagentDisplayStatus(header.id, subagent.status) } }
        : side
          ? { relation: { kind: "side" as const, ...side } }
          : header.parentSession
            ? { relation: { kind: "fork" as const, ...(parentSessionId ? { originSessionId: parentSessionId } : {}) } }
            : {}),
      transient: !filePath || !existsSync(filePath),
    }]))[0] : null;

    return perf?.attach(NextResponse.json(
      {
        sessionId: id,
        filePath,
        info,
        leafId,
        tree,
        ...(summaryTree ? { treeFormat: "summary" as const } : {}),
        snapshotRevision,
        context,
        stats,
        totalActiveMs,
        ...(labels ? { labels } : {}),
        ...(toolNames !== undefined ? { toolNames } : {}),
        ...(wrapperRebuilt ? { wrapperRebuilt: true } : {}),
      },
    )) ?? NextResponse.json(
      {
        sessionId: id,
        filePath,
        info,
        leafId,
        tree,
        ...(summaryTree ? { treeFormat: "summary" as const } : {}),
        snapshotRevision,
        context,
        stats,
        totalActiveMs,
        ...(labels ? { labels } : {}),
        ...(toolNames !== undefined ? { toolNames } : {}),
        ...(wrapperRebuilt ? { wrapperRebuilt: true } : {}),
      },
    );
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// PATCH /api/sessions/[id]  body: { name: string }
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const { name } = await req.json() as { name?: string };
    if (typeof name !== "string") {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    const filePath = await resolveSessionPath(id);
    const trimmed = name.trim();
    // A session a wrapper holds is renamed in it, never on disk behind its back (#1388).
    const renamed = await renameRpcSession(id, trimmed, () => {
      if (!filePath) return false;
      // No wrapper: appendSessionInfo on a fresh manager, bypassing the cache.
      const sm = openSessionManager(filePath, { mutable: true });
      sm.appendSessionInfo(trimmed);
      invalidateSessionManagerCache(filePath);
      invalidateSessionListCache();
      return true;
    });
    if (!renamed) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// DELETE /api/sessions/[id] - the session and the subagent sessions below it (lib/session-delete.ts).
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const { missing } = await deleteSessions([id]);
    if (missing.length > 0) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
