"use client";

import { useEffect, useState } from "react";

const NO_CARDS: ReadonlySet<string> = new Set();

/**
 * The tool names with a web card in this session (ADR 0008, `GET /api/web-plugins`). Asked
 * again when `revision` moves: the event stream reconnected, so the runtime may be new.
 */
export function useWebCards(sessionId: string | undefined, cwd: string | undefined, revision: number): ReadonlySet<string> {
  const [cards, setCards] = useState<{ key: string; names: ReadonlySet<string> } | null>(null);
  const key = sessionId && cwd ? `${sessionId}\u0000${cwd}` : null;
  useEffect(() => {
    if (!sessionId || !cwd) return;
    const requestKey = `${sessionId}\u0000${cwd}`;
    const controller = new AbortController();
    const params = new URLSearchParams({ session: sessionId, cwd });
    fetch(`/api/web-plugins?${params}`, { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<{ cards?: unknown }> : { cards: [] })
      .then((body) => {
        const names = Array.isArray(body.cards) ? body.cards.filter((name): name is string => typeof name === "string") : [];
        setCards((previous) => previous?.key === requestKey
          && previous.names.size === names.length
          && names.every((name) => previous.names.has(name))
          ? previous
          : { key: requestKey, names: new Set(names) });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [cwd, revision, sessionId]);
  return cards && cards.key === key ? cards.names : NO_CARDS;
}
