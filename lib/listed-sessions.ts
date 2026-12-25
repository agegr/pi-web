import type { SessionInfo } from "./types";

// The page's session list, for the composer's `#` picker. The sidebar keeps it
// current (hooks/useSessionCatalog.ts), and it is GET /api/sessions already, a
// download that grows with every session there is.
let listed: SessionInfo[] | null = null;

/** Called with each list the sidebar loads; one whose rows still wait for their titles is not kept. */
export function keepListedSessions(sessions: SessionInfo[] | null): void {
  listed = sessions?.some((session) => session.detailsPending) ? null : sessions;
}

/** The list the sidebar holds, or the server's when it has none yet. */
export async function readListedSessions(): Promise<SessionInfo[]> {
  if (listed) return listed;
  const res = await fetch("/api/sessions");
  if (!res.ok) throw new Error(`sessions fetch failed: ${res.status}`);
  const data = await res.json() as { sessions?: SessionInfo[] };
  return data.sessions ?? [];
}
