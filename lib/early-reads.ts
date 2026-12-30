// The first answers the page needs, asked for while its scripts still load.
//
// The page used to ask for the session list once it had mounted, and for the session in its
// address once that list had landed: the chat waited for the scripts, then the list, then its
// own read, one after the other. An inline script in the document now asks for the session at once
// (lib/early-reads-script.ts, app/page.tsx), and the code that needs an answer takes it from here.
// Each is taken once; whoever finds none asks the server as before.
//
// The list is asked for by this module, as the page's scripts run but before React has mounted: with
// the document it would share the line with scripts still to be downloaded (400 KB for 2,600 sessions:
// the first paint of a first visit over 8 Mbit/s came 0.4 s later).

export const SESSION_SUMMARIES_URL = "/api/sessions?summary=1";
export const SESSION_UI_STATE_URL = "/api/sessions/ui-state";

/** A page that mounts later than this (a frozen tab) asks again. */
const MAX_AGE_MS = 30_000;

interface EarlyReads {
  at: number;
  answers: Record<string, Promise<Response> | undefined>;
}

declare global {
  interface Window {
    __piWebEarlyReads?: EarlyReads;
  }
}

/** `fetch(url)`, or the document's own read of it when that is still to be taken. One that failed on the way is asked for again. */
export function fetchWithEarlyRead(url: string, init?: RequestInit): Promise<Response> {
  const early = typeof window === "undefined" ? undefined : window.__piWebEarlyReads;
  const answer = early?.answers[url];
  if (!early || !answer) return fetch(url, init);
  delete early.answers[url];
  if (Date.now() - early.at > MAX_AGE_MS) return fetch(url, init);
  return answer.catch(() => fetch(url, init));
}

if (typeof window !== "undefined" && window.__piWebEarlyReads) {
  const list = fetch(SESSION_SUMMARIES_URL, { cache: "no-store" });
  list.catch(() => {});
  window.__piWebEarlyReads.answers[SESSION_SUMMARIES_URL] = list;
}
