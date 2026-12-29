import { useCallback, useEffect, useRef, useState } from "react";
import { encodeFilePathForApi } from "@/lib/file-paths";
import { FILE_WATCH_HEARTBEAT_MS, fileVersion, fileVersionChanged } from "@/lib/file-version";
import { pageId, trackEventSource } from "@/lib/page-debug";
import { openEventStream, type EventStream } from "@/lib/shared-event-source";

// A file preview's watch (docs/agents/files-and-access.md, "File viewer watches"): one
// `?type=watch` stream per shown file, a fresh read of its meta when the stream
// (re)connects, and a reload only when the file's version changed meanwhile.

export function getFileApiUrl(
  filePath: string,
  type: "read" | "download" | "meta" | "preview" | "watch" | "html-preview",
  sourceSessionId?: string | null,
  params: Record<string, string | number | undefined> = {},
): string {
  const encoded = encodeFilePathForApi(filePath);
  const searchParams = new URLSearchParams({ type });
  if (sourceSessionId) searchParams.set("sessionId", sourceSessionId);
  // A watch is a stream: the page that holds it, for the Debug panel's connected pages.
  if (type === "watch") searchParams.set("holder", pageId());
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) searchParams.set(key, String(value));
  }
  return `/api/files/${encoded}?${searchParams.toString()}`;
}

/**
 * Keeps a viewer's file watch alive. The browser never retries an EventSource
 * whose reconnect got an HTTP error (a proxy's 502 while pi-web restarts), and a
 * half-open connection (sleep, a dropped NAT entry) goes quiet without one.
 * Either way the viewer opens a new watch; its `connected` reads the file again
 * if it changed meanwhile.
 */
export function useWatchRecovery(): [number, (es: EventStream) => () => void] {
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  const supervise = useCallback((es: EventStream) => {
    let stale: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const reopen = () => {
      clearTimeout(stale);
      es.close();
      retry ??= setTimeout(() => setAttempt((n) => n + 1), Math.min(1000 * 2 ** failures.current++, FILE_WATCH_HEARTBEAT_MS));
    };
    const alive = () => {
      clearTimeout(stale);
      stale = setTimeout(reopen, FILE_WATCH_HEARTBEAT_MS * 2.5);
    };
    es.addEventListener("connected", () => { failures.current = 0; });
    for (const name of ["connected", "change", "ping"]) es.addEventListener(name, alive);
    es.addEventListener("error", () => { if (es.readyState === EventSource.CLOSED) reopen(); });
    alive();
    return () => { clearTimeout(stale); clearTimeout(retry); };
  }, []);
  return [attempt, supervise];
}

export interface FileWatchOptions {
  filePath: string;
  sourceSessionId?: string | null;
  /** Only the active tab's viewer watches. */
  enabled: boolean;
  /** The file's content changed, or another file shows: drop what was measured of the old one. */
  onNewContent?: () => void;
  /** Why a file of this size is not previewed, or null: then it stays as it was. */
  tooLarge?: (size: number) => string | null;
  /** Read the file's meta as soon as it shows, whether or not it is watched. */
  readMetaAtOnce?: boolean;
}

/**
 * A media or document viewer's file state: `bust` grows each time the file's content
 * changed (a preview URL keyed on it loads again), `size` and `error` as its meta says,
 * and `watching` while the watch stream is connected.
 */
export function useFileWatch({ filePath, sourceSessionId, enabled, onNewContent, tooLarge, readMetaAtOnce = false }: FileWatchOptions) {
  const [watching, setWatching] = useState(false);
  const [watchAttempt, superviseWatch] = useWatchRecovery();
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventStream | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);
  const onNewContentRef = useRef(onNewContent);
  onNewContentRef.current = onNewContent;
  const tooLargeRef = useRef(tooLarge);
  tooLargeRef.current = tooLarge;

  /** Notes a size the meta or a change reported; false when the file is too large to preview. */
  const acceptSize = (next: number) => {
    setSize(next);
    const reason = tooLargeRef.current?.(next) ?? null;
    if (reason) setError(reason);
    return reason === null;
  };

  useEffect(() => {
    setBust(0);
    setSize(null);
    onNewContentRef.current?.();
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;
    if (!readMetaAtOnce) return;

    let active = true;
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
      .then((r) => r.json())
      .then((d: { size?: number; error?: string }) => {
        if (!active || requestId !== syncRequestRef.current) return;
        if (d.error) setError(d.error);
        if (typeof d.size === "number") acceptSize(d.size);
      })
      .catch((nextError) => {
        if (active && requestId === syncRequestRef.current) setError(String(nextError));
      });

    return () => {
      active = false;
    };
  }, [filePath, sourceSessionId, readMetaAtOnce]);

  useEffect(() => {
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    if (!enabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((response) => response.json())
        .then((next: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (next.error) {
            setError(next.error);
            return;
          }
          if (typeof next.size === "number" && !acceptSize(next.size)) return;
          setError(null);
          const version = fileVersion(next);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          onNewContentRef.current?.();
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const es = trackEventSource("file-watch", openEventStream(getFileApiUrl(filePath, "watch", sourceSessionId)), filePath);
    esRef.current = es;
    const stopSupervising = superviseWatch(es);

    es.addEventListener("connected", () => {
      setWatching(true);
      synchronize();
    });
    es.addEventListener("change", (e) => {
      syncRequestRef.current += 1;
      shownVersionRef.current = null;
      try {
        const d = JSON.parse((e as MessageEvent).data) as { size?: number; mtime?: string };
        shownVersionRef.current = fileVersion(d);
        if (typeof d.size === "number" && !acceptSize(d.size)) return;
      } catch { /* ignore */ }
      onNewContentRef.current?.();
      setError(null);
      setBust((b) => b + 1);
    });
    const markDisconnected = () => {
      setWatching(false);
    };
    es.addEventListener("error", markDisconnected);
    es.onerror = markDisconnected;

    return () => {
      active = false;
      es.close();
      stopSupervising();
      if (esRef.current === es) esRef.current = null;
    };
  }, [filePath, sourceSessionId, enabled, watchAttempt, superviseWatch]);

  return { watching, bust, size, error, setError };
}
