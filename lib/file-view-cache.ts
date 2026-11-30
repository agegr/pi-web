import type { GitFileDiffResponse } from "./git-types";

export const FILE_VIEW_CACHE_MAX_ENTRIES = 20;
export const FILE_VIEW_CACHE_MAX_BYTES = 10 * 1024 * 1024;

export interface CachedFileData {
  content: string;
  language: string;
  size: number;
  nextOffset: number;
  truncated: boolean;
  binary?: boolean;
}

export interface CachedHtmlFull {
  text?: string;
  error?: string;
  version?: string | null;
}

export interface FileViewCacheEntry {
  data: CachedFileData;
  version: string | null;
  gitDiff?: GitFileDiffResponse | null;
  gitDiffResolved?: boolean;
  htmlFull?: CachedHtmlFull | null;
}

export interface FileViewCache {
  get(key: string): FileViewCacheEntry | undefined;
  set(key: string, entry: FileViewCacheEntry): void;
  patch(key: string, update: Partial<Pick<FileViewCacheEntry, "gitDiff" | "gitDiffResolved" | "htmlFull">>): void;
  delete(key: string): void;
  deleteByPathPrefix(targetPath: string): void;
  clear(): void;
  readonly size: number;
  readonly totalBytes: number;
}

export function fileViewCacheKey(filePath: string, sourceSessionId?: string | null): string {
  return `${sourceSessionId ?? ""}\0${filePath}`;
}

function keyFilePath(key: string): string {
  const sep = key.indexOf("\0");
  return sep === -1 ? key : key.slice(sep + 1);
}

function matchesPathOrChild(filePath: string, targetPath: string): boolean {
  if (filePath === targetPath) return true;
  for (const separator of ["/", "\\"]) {
    const prefix = targetPath.endsWith(separator) ? targetPath : targetPath + separator;
    if (filePath.startsWith(prefix)) return true;
  }
  return false;
}

function measureEntryBytes(entry: FileViewCacheEntry): number {
  return (
    entry.data.content.length
    + (entry.htmlFull?.text?.length ?? 0)
    + (entry.gitDiff?.patch?.length ?? 0)
  );
}

/**
 * Bounded LRU cache for loaded text file views (content, file version, git
 * diff, and full HTML preview payload). Capped by both entry count and total
 * cached text size so switching across many files stays instant without
 * unbounded memory growth.
 */
export function createFileViewCache(options: {
  maxEntries?: number;
  maxBytes?: number;
} = {}): FileViewCache {
  const maxEntries = options.maxEntries ?? FILE_VIEW_CACHE_MAX_ENTRIES;
  const maxBytes = options.maxBytes ?? FILE_VIEW_CACHE_MAX_BYTES;
  const entries = new Map<string, { entry: FileViewCacheEntry; bytes: number }>();
  let totalBytes = 0;

  const removeKey = (key: string) => {
    const existing = entries.get(key);
    if (!existing) return;
    entries.delete(key);
    totalBytes -= existing.bytes;
  };

  const evictIfNeeded = () => {
    while (entries.size > maxEntries || totalBytes > maxBytes) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      removeKey(oldestKey);
    }
  };

  return {
    get(key: string): FileViewCacheEntry | undefined {
      const existing = entries.get(key);
      if (!existing) return undefined;
      entries.delete(key);
      entries.set(key, existing);
      return existing.entry;
    },
    set(key: string, entry: FileViewCacheEntry): void {
      removeKey(key);
      const bytes = measureEntryBytes(entry);
      // Never evict the entire cache for a single oversized payload.
      if (bytes > maxBytes || maxEntries <= 0) return;
      entries.set(key, { entry, bytes });
      totalBytes += bytes;
      evictIfNeeded();
    },
    patch(key: string, update: Partial<Pick<FileViewCacheEntry, "gitDiff" | "gitDiffResolved" | "htmlFull">>): void {
      const existing = entries.get(key);
      if (!existing) return;
      const merged: FileViewCacheEntry = { ...existing.entry, ...update };
      this.set(key, merged);
    },
    delete(key: string): void {
      removeKey(key);
    },
    deleteByPathPrefix(targetPath: string): void {
      for (const key of [...entries.keys()]) {
        if (matchesPathOrChild(keyFilePath(key), targetPath)) {
          removeKey(key);
        }
      }
    },
    clear(): void {
      entries.clear();
      totalBytes = 0;
    },
    get size(): number {
      return entries.size;
    },
    get totalBytes(): number {
      return totalBytes;
    },
  };
}

export const fileViewCache = createFileViewCache();
