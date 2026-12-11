import { NextResponse } from "next/server";
import { existsSync, statSync } from "fs";
import {
  attachSessionProjectInfo,
  getSessionSettings,
  openSessionManager,
  resolveSessionPath,
  resolveSessionIdByPath,
  sessionFileStats,
  invalidateSessionListCache,
  invalidateSessionManagerCache,
  buildSessionContext,
  SM_CACHE_LIMITS,
} from "@/lib/session-reader";
import { getLiveRpcSession, renameRpcSession, subagentDisplayStatus } from "@/lib/rpc-manager";
import { projectTreeForResponse, toSummaryTree } from "@/lib/project-tree";
import { computeSessionTotalActiveMs } from "@/lib/session-timing";
import { computeSessionStats } from "@/lib/session-stats";
import { startServerPerf } from "@/lib/perf";
import { computeSessionRevision } from "@/lib/session-revision";
import { readSubagentRun, readSubagentSessionResources } from "@/lib/subagents";
import { readSideRelation, sideOwnEntries } from "@/lib/side-session";
import { readSessionToolSelection } from "@/lib/session-tool-selection";
import { deleteSessions } from "@/lib/session-delete";
import { NOTICE_SETTING_KEYS } from "@/lib/transcript-notices";
import { attachTranscriptNotices, readNoticeSettings, readSessionTranscriptNotices } from "@/lib/transcript-notices-server";
import {
  buildOversizeViewVariantKey,
  getCachedOversizeSessionView,
  setCachedOversizeSessionSummary,
  setCachedOversizeSessionView,
  type OversizeSessionMeta,
} from "@/lib/oversize-session-cache";
import type { SessionContext, SessionHeader } from "@/lib/types";

function noticeSettingsCacheKey(cwd: string): string {
  if (!cwd) return "";
  const settings = readNoticeSettings(cwd);
  return NOTICE_SETTING_KEYS.map((key) => (settings[key] ? "1" : "0")).join("");
}

function formatFirstMessage(firstUserMessage: { content: unknown } | undefined): string {
  if (!firstUserMessage) return "(no messages)";
  const content = firstUserMessage.content;
  if (typeof content === "string") return content || "(no messages)";
  if (Array.isArray(content)) {
    const textBlock = content.find((block: { type: string }) => block.type === "text") as { text: string } | undefined;
    return textBlock?.text ?? "(no messages)";
  }
  return "(no messages)";
}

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
    const summaryTree = searchParams.get("tree") === "summary";
    const deferThinking = searchParams.has("deferThinking");
    const deferToolResultImages = searchParams.has("deferMedia");
    const rawTail = Number(searchParams.get("tail"));
    const tail = Number.isFinite(rawTail) && rawTail > 0 ? Math.min(rawTail, 1000) : 50;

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
    const resolvedPath = liveRpc ? null : await resolveSessionPath(id);
    if (!liveRpc && !resolvedPath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const preStats = !liveRpc && resolvedPath ? sessionFileStats(resolvedPath) : null;
    const cachedOversize = preStats && preStats.bytes > SM_CACHE_LIMITS.maxFileBytes
      ? getCachedOversizeSessionView(resolvedPath!, preStats.fingerprint, (cwd) =>
          buildOversizeViewVariantKey({
            sessionId: id,
            summaryTree,
            tail,
            deferThinking,
            deferToolResultImages,
            noticesKey: noticeSettingsCacheKey(cwd),
          }))
      : null;

    let filePath: string;
    let header: SessionHeader | null;
    let leafId: string | null;
    let tree: unknown;
    let context: SessionContext;
    let meta: OversizeSessionMeta;
    let hasTranscriptNotices: boolean;

    if (cachedOversize) {
      filePath = resolvedPath!;
      meta = cachedOversize.meta;
      header = meta.header;
      leafId = meta.leafId;
      tree = cachedOversize.view.tree;
      context = cachedOversize.view.context;
      hasTranscriptNotices = cachedOversize.view.hasTranscriptNotices;
      perf?.span("open");
    } else {
      const sm = liveRpc?.inner.sessionManager ?? openSessionManager(resolvedPath!);
      perf?.span("open");
      filePath = liveRpc?.sessionFile || sm.getSessionFile() || resolvedPath || "";
      const entries = sm.getEntries();
      leafId = sm.getLeafId();
      tree = summaryTree
        ? toSummaryTree(projectTreeForResponse(sm.getTree()))
        : projectTreeForResponse(sm.getTree());
      perf?.span("tree");
      // pi's notices.* (#1265): cache, cost and provider notices on the messages they follow.
      header = sm.getHeader();
      const transcriptNotices = readSessionTranscriptNotices({
        entries: entries,
        cwd: header?.cwd ?? "",
        leafId: leafId,
        models: liveRpc?.inner.modelRuntime,
      });
      hasTranscriptNotices = Boolean(transcriptNotices);
      context = attachTranscriptNotices(buildSessionContext(entries, leafId, {
        deferThinking,
        deferToolResultImages,
        tail,
        sessionId: id, // local: lazy URLs for historical tool-result images
      }), transcriptNotices);
      perf?.span("context");
      const ownEntries = sideOwnEntries(entries);
      const totalActiveMs = computeSessionTotalActiveMs(ownEntries);
      // Cumulative usage over ALL entries, including history compacted away —
      // the same aggregation the SDK's getSessionStats() uses. Lets the client
      // keep monotonic token/cost counters across compaction and page reloads.
      const stats = computeSessionStats(ownEntries);
      perf?.span("stats");
      const latestEntry = entries[entries.length - 1] as { id?: string } | undefined;
      const latestEntryId = typeof latestEntry?.id === "string" ? latestEntry.id : null;
      const sessionName = sm.getSessionName();
      const firstUserEntry = entries.find((entry) => entry.type === "message" && entry.message.role === "user");
      const firstUserMessage = firstUserEntry?.type === "message" ? (firstUserEntry.message as { content: unknown }) : undefined;
      const firstMessage = formatFirstMessage(firstUserMessage);
      const subagent = header
        ? readSubagentRun(entries, header.id, filePath)
        : null;
      const side = !subagent && header ? readSideRelation(entries) : null;
      const toolNames = readSubagentSessionResources(entries)?.tools
        ?? readSessionToolSelection(entries);

      meta = {
        header,
        leafId: leafId ?? null,
        entryCount: entries.length,
        latestEntryId,
        sessionName,
        firstMessage,
        stats,
        totalActiveMs,
        subagent,
        side,
        toolNames,
      };

      if (!liveRpc && filePath) {
        // Re-stat after SessionManager.open(): legacy session headers may be migrated in place.
        const postStats = sessionFileStats(filePath);
        if (postStats && postStats.bytes > SM_CACHE_LIMITS.maxFileBytes) {
          const variantKey = buildOversizeViewVariantKey({
            sessionId: id,
            summaryTree,
            tail,
            deferThinking,
            deferToolResultImages,
            noticesKey: noticeSettingsCacheKey(header?.cwd ?? ""),
          });
          setCachedOversizeSessionView(filePath, postStats.fingerprint, variantKey, meta, {
            tree,
            context,
            hasTranscriptNotices,
          });
          setCachedOversizeSessionSummary(filePath, postStats.fingerprint, {
            tokens: stats.tokens,
            cost: stats.cost,
            toolCalls: stats.toolCalls,
            totalActiveMs,
            ...getSessionSettings(entries, leafId),
          });
        }
      }
    }

    // Opaque freshness token for the session view cache. Derived from the
    // disk fingerprint and the actual read source; null tells the client the
    // snapshot is unstable and must not be cached as fresh.
    const snapshotRevision = computeSessionRevision({
      filePath,
      // The notices switch changes the messages without touching the file.
      sourceId: `${liveRpc ? `runtime:${String(liveRpc.inner.sessionId)}` : "disk"}${hasTranscriptNotices ? "+notices" : ""}`,
      entryCount: meta.entryCount,
      latestEntryId: meta.latestEntryId,
      leafId: leafId ?? null,
    });

    let modified = header?.timestamp ?? new Date().toISOString();
    try { modified = statSync(filePath).mtime.toISOString(); } catch { /* use header timestamp */ }
    const parentSessionId = header?.parentSession
      ? await resolveSessionIdByPath(header.parentSession)
      : undefined;
    const info = header ? (await attachSessionProjectInfo([{
      path: filePath,
      id: header.id,
      cwd: header.cwd ?? "",
      name: meta.sessionName,
      created: header.timestamp,
      modified,
      messageCount: meta.stats.totalMessages,
      firstMessage: meta.firstMessage,
      parentSessionId,
      ...(meta.subagent
        ? { relation: { kind: "subagent" as const, parentSessionId: meta.subagent.parentSessionId, profile: meta.subagent.profile, description: meta.subagent.description, status: subagentDisplayStatus(header.id, meta.subagent.status) } }
        : meta.side
          ? { relation: { kind: "side" as const, ...meta.side } }
          : header.parentSession
            ? { relation: { kind: "fork" as const, ...(parentSessionId ? { originSessionId: parentSessionId } : {}) } }
            : {}),
      transient: !filePath || !existsSync(filePath),
    }]))[0] : null;

    const payload = {
      sessionId: id,
      filePath,
      info,
      leafId,
      tree,
      ...(summaryTree ? { treeFormat: "summary" as const } : {}),
      snapshotRevision,
      context,
      stats: meta.stats,
      totalActiveMs: meta.totalActiveMs,
      ...(meta.toolNames !== undefined ? { toolNames: meta.toolNames } : {}),
      ...(wrapperRebuilt ? { wrapperRebuilt: true } : {}),
    };
    return perf?.attach(NextResponse.json(payload)) ?? NextResponse.json(payload);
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
