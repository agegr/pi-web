"use client";

import { useEffect, useState } from "react";
import { parseResponseExtensions, type ResponseExtension } from "@/lib/response-extension";

const NO_RESPONSE_EXTENSIONS: readonly ResponseExtension[] = Object.freeze([]);

function responsePayload(body: unknown): unknown {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object") {
    const record = body as { responses?: unknown; extensions?: unknown };
    return record.responses ?? record.extensions;
  }
  return undefined;
}

function sameExtensions(left: readonly ResponseExtension[], right: readonly ResponseExtension[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((entry, index) => JSON.stringify(entry) === JSON.stringify(right[index]));
}

/**
 * The static response extensions declared next to this live session's web cards
 * (`GET /api/web-plugins?session=&responses=1`), asked again when `revision` moves.
 * Never reads folder-recalled cards: a session with no live runtime answers empty.
 *
 * A new session or revision drops the old definitions at once, and an in-flight response
 * for an older request is ignored (and its fetch aborted). Any failed or malformed request
 * answers empty rather than keeping definitions that may have been disabled or removed.
 */
export function useResponseExtensions(sessionId: string | undefined, revision: number): readonly ResponseExtension[] {
  const [state, setState] = useState<{ key: string; extensions: readonly ResponseExtension[] } | null>(null);
  const key = sessionId ? `${sessionId}\u0000${revision}` : null;
  useEffect(() => {
    if (!sessionId || key === null) return;
    const requestKey = key;
    const controller = new AbortController();
    let active = true;
    // Drop definitions from another session or revision in the same effect turn.
    setState(null);
    const setEmpty = () => {
      if (!active || controller.signal.aborted) return;
      setState((previous) => previous?.key === requestKey && previous.extensions.length === 0
        ? previous
        : { key: requestKey, extensions: NO_RESPONSE_EXTENSIONS });
    };
    const params = new URLSearchParams({ session: sessionId, responses: "1" });
    void (async () => {
      try {
        const response = await fetch(`/api/web-plugins?${params}`, { cache: "no-store", signal: controller.signal });
        if (!active || controller.signal.aborted) return;
        if (!response.ok) {
          setEmpty();
          return;
        }
        const body = await response.json() as unknown;
        if (!active || controller.signal.aborted) return;
        const parsed = parseResponseExtensions(responsePayload(body));
        const extensions = parsed.length === 0 ? NO_RESPONSE_EXTENSIONS : parsed;
        setState((previous) => previous?.key === requestKey && sameExtensions(previous.extensions, extensions)
          ? previous
          : { key: requestKey, extensions });
      } catch {
        setEmpty();
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [key, sessionId]);
  return state && key !== null && state.key === key ? state.extensions : NO_RESPONSE_EXTENSIONS;
}
