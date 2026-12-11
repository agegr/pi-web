import { sessionPathKey } from "./session-path";
import type { SessionContext, SessionHeader } from "./types";
import type { SessionFileStats, SessionUsageSummary } from "./session-stats";
import type { SubagentRunInfo } from "./subagents";

/**
 * Bounded derived-view and stats cache for idle session files larger than
 * `SM_CACHE_LIMITS.maxFileBytes` (64 MiB).
 *
 * Caching full `SessionManager` instances for huge transcripts pins ~94 MiB
 * of raw JSONL entries per session. Retaining only the small derived response
 * slice (`tree`, tailed `context`, pre-aggregated `stats` and metadata) keeps
 * memory under 24 MiB total while turning repeat `GET /api/sessions/[id]` and
 * `POST /api/sessions/stats` polls on idle oversize sessions into ~1 ms hits
 * with zero full-file re-parses.
 *
 * Safety: never stores `SessionManager` or raw `SessionEntry[]`; invalidated by
 * disk fingerprint (`size:mtimeMs`), `invalidateSessionManagerCache()`, and
 * per-variant `notices.*` setting state.
 */

export const OVERSIZE_CACHE_LIMITS = {
  /** Maximum distinct oversize files held in the view cache. */
  maxViewEntries: 8,
  /** Maximum distinct query/settings variants held per cached file. */
  maxViewsPerFile: 2,
  /** Largest single file entry (metadata + retained variants) allowed in cache. */
  maxViewEntryBytes: 8 * 1024 * 1024,
  /** Summed derived bytes across all cached oversize files. */
  maxViewTotalBytes: 24 * 1024 * 1024,
  /** Maximum oversize usage summaries held for POST /api/sessions/stats. */
  maxSummaryEntries: 64,
};

export interface OversizeSessionMeta {
  header: SessionHeader | null;
  leafId: string | null;
  entryCount: number;
  latestEntryId: string | null;
  sessionName: string | undefined;
  firstMessage: string;
  stats: SessionFileStats;
  totalActiveMs: number;
  subagent: SubagentRunInfo | null;
  side: { parentSessionId: string } | null;
  toolNames: string[] | undefined;
}

export interface OversizeSessionViewVariant {
  tree: unknown;
  context: SessionContext;
  hasTranscriptNotices: boolean;
  bytes: number;
}

interface OversizeViewFileEntry {
  fingerprint: string;
  meta: OversizeSessionMeta;
  metaBytes: number;
  views: Map<string, OversizeSessionViewVariant>;
  totalBytes: number;
}

interface OversizeSummaryEntry {
  fingerprint: string;
  summary: SessionUsageSummary;
}

declare global {
  var __piOversizeSessionViewCache: Map<string, OversizeViewFileEntry> | undefined;
  var __piOversizeSessionSummaryCache: Map<string, OversizeSummaryEntry> | undefined;
}

function getViewCache(): Map<string, OversizeViewFileEntry> {
  if (!globalThis.__piOversizeSessionViewCache) globalThis.__piOversizeSessionViewCache = new Map();
  return globalThis.__piOversizeSessionViewCache;
}

function getSummaryCache(): Map<string, OversizeSummaryEntry> {
  if (!globalThis.__piOversizeSessionSummaryCache) globalThis.__piOversizeSessionSummaryCache = new Map();
  return globalThis.__piOversizeSessionSummaryCache;
}

function sumVariantBytes(views: Map<string, OversizeSessionViewVariant>): number {
  let total = 0;
  for (const variant of views.values()) total += variant.bytes;
  return total;
}

function evictViewCache(cache: Map<string, OversizeViewFileEntry>): void {
  let total = 0;
  for (const entry of cache.values()) total += entry.totalBytes;
  while (cache.size > OVERSIZE_CACHE_LIMITS.maxViewEntries || total > OVERSIZE_CACHE_LIMITS.maxViewTotalBytes) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    total -= cache.get(oldestKey)?.totalBytes ?? 0;
    cache.delete(oldestKey);
  }
}

export function buildOversizeViewVariantKey(params: {
  sessionId: string;
  summaryTree: boolean;
  tail: number;
  deferThinking: boolean;
  deferToolResultImages: boolean;
  noticesKey: string;
}): string {
  return `${params.sessionId}:${params.summaryTree ? 1 : 0}:${params.tail}:${params.deferThinking ? 1 : 0}:${params.deferToolResultImages ? 1 : 0}:${params.noticesKey}`;
}

export function getCachedOversizeSessionView(
  filePath: string,
  fingerprint: string,
  resolveVariantKey: (cwd: string) => string,
): { meta: OversizeSessionMeta; view: OversizeSessionViewVariant } | null {
  const cache = getViewCache();
  const pathKey = sessionPathKey(filePath);
  const entry = cache.get(pathKey);
  if (!entry) return null;
  if (entry.fingerprint !== fingerprint) {
    cache.delete(pathKey);
    return null;
  }
  const variantKey = resolveVariantKey(entry.meta.header?.cwd ?? "");
  const view = entry.views.get(variantKey);
  if (!view) return null;

  // Touch LRU order on both variant map and file map.
  entry.views.delete(variantKey);
  entry.views.set(variantKey, view);
  cache.delete(pathKey);
  cache.set(pathKey, entry);
  return { meta: entry.meta, view };
}

export function setCachedOversizeSessionView(
  filePath: string,
  fingerprint: string,
  variantKey: string,
  meta: OversizeSessionMeta,
  view: Omit<OversizeSessionViewVariant, "bytes">,
): boolean {
  const cache = getViewCache();
  const pathKey = sessionPathKey(filePath);
  const existing = cache.get(pathKey);
  const sameFingerprint = existing !== undefined && existing.fingerprint === fingerprint;

  const viewBytes = JSON.stringify(view).length;
  const metaBytes = sameFingerprint ? existing.metaBytes : JSON.stringify(meta).length;
  if (metaBytes + viewBytes > OVERSIZE_CACHE_LIMITS.maxViewEntryBytes) {
    // Drop any outdated entry for this path, but never evict valid entries for an oversize view.
    if (existing && !sameFingerprint) cache.delete(pathKey);
    return false;
  }

  const views = sameFingerprint ? new Map(existing.views) : new Map<string, OversizeSessionViewVariant>();
  views.delete(variantKey);
  views.set(variantKey, { ...view, bytes: viewBytes });

  while (views.size > OVERSIZE_CACHE_LIMITS.maxViewsPerFile) {
    const oldestVariant = views.keys().next().value;
    if (oldestVariant === undefined) break;
    views.delete(oldestVariant);
  }
  while (views.size > 1 && metaBytes + sumVariantBytes(views) > OVERSIZE_CACHE_LIMITS.maxViewEntryBytes) {
    const oldestVariant = views.keys().next().value;
    if (oldestVariant === undefined) break;
    views.delete(oldestVariant);
  }

  const nextEntry: OversizeViewFileEntry = {
    fingerprint,
    meta: sameFingerprint ? existing.meta : meta,
    metaBytes,
    views,
    totalBytes: metaBytes + sumVariantBytes(views),
  };

  cache.delete(pathKey);
  cache.set(pathKey, nextEntry);
  evictViewCache(cache);
  return true;
}

export function getCachedOversizeSessionSummary(filePath: string, fingerprint: string): SessionUsageSummary | null {
  const cache = getSummaryCache();
  const pathKey = sessionPathKey(filePath);
  const entry = cache.get(pathKey);
  if (!entry) return null;
  if (entry.fingerprint !== fingerprint) {
    cache.delete(pathKey);
    return null;
  }
  cache.delete(pathKey);
  cache.set(pathKey, entry);
  return entry.summary;
}

export function setCachedOversizeSessionSummary(
  filePath: string,
  fingerprint: string,
  summary: SessionUsageSummary,
): void {
  const cache = getSummaryCache();
  const pathKey = sessionPathKey(filePath);
  cache.delete(pathKey);
  cache.set(pathKey, { fingerprint, summary });
  while (cache.size > OVERSIZE_CACHE_LIMITS.maxSummaryEntries) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

export function invalidateOversizeSessionCache(filePath?: string): void {
  const viewCache = getViewCache();
  const summaryCache = getSummaryCache();
  if (filePath === undefined) {
    viewCache.clear();
    summaryCache.clear();
    return;
  }
  const pathKey = sessionPathKey(filePath);
  viewCache.delete(pathKey);
  summaryCache.delete(pathKey);
}
