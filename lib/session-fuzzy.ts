// Pure helpers for the chat input's # session autocomplete. Mirrors the @ file
// autocomplete (lib/file-fuzzy.ts): a `#` at line start or after whitespace or
// CJK punctuation opens the picker, entries are ranked by name / first message
// / cwd, and picking one adds a session reference to the composer
// (lib/session-reference-target.ts), which the server quotes at send time.

import type { SessionInfo } from "@/lib/types";
import { AUTOCOMPLETE_SEPARATOR } from "./file-fuzzy";

export interface HashQueryMatch {
  /** Index of the "#" character in the text */
  start: number;
  /** Text typed after the "#"; may be empty */
  query: string;
}

/**
 * A `#` at the line's start or after the separators of the `@` file token: "看一下：#agent".
 * Not after an opening bracket or a backtick, where `@` starts a token too: `(#fff` and
 * "`#fff" are colors, and the open menu would take the Enter.
 */
const HASH_START = new RegExp(`(?:^|${AUTOCOMPLETE_SEPARATOR.source})#`, "gu");

/**
 * Detect a # session token immediately before the cursor. The # must stand at
 * the line's start or after whitespace or CJK punctuation, so "C#", a color in
 * brackets or backticks and a CJK letter before it never trigger. Nor do
 * Markdown headings: `# ` and `## foo` are headings, and the menu closes as soon
 * as the hashes are followed by a space.
 *
 * Once the query has begun it may hold spaces, so several words narrow the list
 * (#1716 asked for the sidebar's multi-word search): `#agent harness` stays one
 * token, while a space right after the `#` is still a heading. A later `#` that
 * starts a token begins a token of its own: `see #1801 and #agent` searches
 * "agent", not "1801 and #agent".
 *
 * A number is an issue or a pull request, not a search: with the menu open over
 * `fix issue #12`, Enter swapped the number for a session that happened to
 * mention 12 instead of sending. It ends where its digits do, as in `#12 again`
 * or `#12的问题`; one that runs on into a word (`#3d-viewer`, `#2026-12`) searches.
 */
export function extractHashQuery(textBeforeCursor: string): HashQueryMatch | null {
  // One line only: a token never spans a line break.
  const lineStart = textBeforeCursor.lastIndexOf("\n") + 1;
  const line = textBeforeCursor.slice(lineStart);
  let hash = -1;
  for (const match of line.matchAll(HASH_START)) hash = match.index + match[0].length - 1;
  if (hash === -1) return null;
  const query = line.slice(hash + 1);
  // `# `, `## `, `### ` … is a Markdown heading: a space right after the
  // hashes is the title being typed, not a session search.
  if (/^#*\s/.test(query)) return null;
  if (/^\d+(?![\w-])/.test(query)) return null;
  return {
    start: lineStart + hash,
    query,
  };
}

export const HASH_RESULT_LIMIT = 20;

function scoreSession(session: SessionInfo, lowerQuery: string): number {
  const name = (session.name ?? "").toLowerCase();
  const firstMessage = session.firstMessage.toLowerCase();
  const cwdBase = (session.cwd.split(/[\\/]/).pop() ?? session.cwd).toLowerCase();
  if (name === lowerQuery) return 100;
  if (name.startsWith(lowerQuery)) return 80;
  if (firstMessage.startsWith(lowerQuery)) return 70;
  if (name.includes(lowerQuery)) return 50;
  if (firstMessage.includes(lowerQuery)) return 40;
  if (cwdBase.startsWith(lowerQuery)) return 30;
  if (cwdBase.includes(lowerQuery)) return 20;
  return 0;
}

/** Rank sessions by name / first message / cwd; an empty query shows the most
 *  recent first (the catalogue arrives in `modified` descending order). A
 *  `currentRoot` (the composer's project root) puts that project's sessions
 *  before every other, as OpenCode ranks its @ session search. */
export function filterSessionEntries(
  sessions: SessionInfo[],
  query: string,
  limit: number = HASH_RESULT_LIMIT,
  currentRoot?: string,
): SessionInfo[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const inProject = (session: SessionInfo) => !!currentRoot && (session.projectRoot ?? session.cwd) === currentRoot;
  if (!terms.length) {
    return [...sessions]
      .sort((a, b) => Number(inProject(b)) - Number(inProject(a)) || b.modified.localeCompare(a.modified))
      .slice(0, limit);
  }
  const scored = sessions
    .map((session) => {
      let score = 0;
      for (const term of terms) {
        const termScore = scoreSession(session, term);
        // A word that matches nothing drops the session: the words narrow together.
        if (termScore === 0) return { session, score: 0 };
        score += termScore;
      }
      return { session, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) =>
      Number(inProject(b.session)) - Number(inProject(a.session))
      || b.score - a.score
      || b.session.modified.localeCompare(a.session.modified));
  return scored.slice(0, limit).map((entry) => entry.session);
}
