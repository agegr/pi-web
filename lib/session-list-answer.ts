import { randomUUID } from "node:crypto";
import type { SessionInfo } from "./types";

// GET /api/sessions without redoing the whole catalogue per page and per version bump. Each row
// is serialised once per object (the cached list keeps its rows for a generation), and the last
// answers are kept as id → JSON maps under a token, so a page that names the answer it holds
// (`?since=<token>`) gets only the rows that changed and the ids that left. Every run's end bumps
// the version, so every open page reloaded the whole list (2.6 MB for 2,400 sessions) each time.

const ANSWERS_KEPT = 16;

export interface SessionListAnswer {
  /** `<process>.<n>`: a restarted server knows none of the tokens its pages hold. */
  token: string;
  /** Row JSON by id, in list order. */
  rows: Map<string, string>;
  /** The rows as one JSON array, built for the first page that needs them all. */
  array?: string;
}

declare global {
  var __piSessionListAnswers: { epoch: string; count: number; kept: SessionListAnswer[] } | undefined;
}

function answers() {
  return globalThis.__piSessionListAnswers ??= { epoch: randomUUID().slice(0, 8), count: 0, kept: [] };
}

const rowJson = new WeakMap<SessionInfo, string>();

/** The answer for this list: the last one again while every row and its place are the same. */
export function sessionListAnswer(sessions: readonly SessionInfo[]): SessionListAnswer {
  const state = answers();
  const latest = state.kept.at(-1);
  const latestIds = latest?.rows.keys();
  let same = latest?.rows.size === sessions.length;
  const rows = new Map<string, string>();
  for (const session of sessions) {
    let json = rowJson.get(session);
    if (json === undefined) {
      json = JSON.stringify(session);
      // A rebuilt list has new row objects: keep one copy of each unchanged row's JSON.
      const previous = latest?.rows.get(session.id);
      if (previous === json) json = previous;
      rowJson.set(session, json);
    }
    if (same && (latestIds?.next().value !== session.id || latest?.rows.get(session.id) !== json)) same = false;
    rows.set(session.id, json);
  }
  if (same && latest) return latest;
  // Only the newest answer is sent whole; the older ones are compared against.
  if (latest) delete latest.array;
  const answer = { token: `${state.epoch}.${++state.count}`, rows };
  state.kept.push(answer);
  if (state.kept.length > ANSWERS_KEPT) state.kept.shift();
  return answer;
}

/** What a response carries of an answer. Without `removed`, `array` is the whole list. */
export interface SessionListRows {
  /** The `sessions` array as JSON. */
  array: string;
  /** Against an answer the page holds: the ids that left since. */
  removed?: string[];
  /** The id each row of `array` comes right after in the list, null for the first. */
  after?: (string | null)[];
}

/**
 * Against a kept answer the page holds, only the rows added or changed since then, each with the
 * row before it: the page has the server's order without a sort rule of its own, which equal times
 * would need to repeat exactly (the scanner orders those by mtime and file name). Rows that
 * changed places among themselves get the whole list.
 */
export function sessionListRows(answer: SessionListAnswer, since: string | null): SessionListRows {
  const held = since ? answers().kept.find((kept) => kept.token === since) : undefined;
  const whole = () => ({ array: answer.array ??= `[${[...answer.rows.values()].join(",")}]` });
  if (!held) return whole();
  const removed: string[] = [];
  const kept: string[] = [];
  for (const [id, json] of held.rows) {
    const now = answer.rows.get(id);
    if (now === undefined) removed.push(id);
    else if (now === json) kept.push(id);
  }
  const changed: string[] = [];
  const after: (string | null)[] = [];
  let previous: string | null = null;
  let place = 0;
  for (const [id, json] of answer.rows) {
    if (held.rows.get(id) !== json) {
      changed.push(json);
      after.push(previous);
    } else if (kept[place++] !== id) return whole();
    previous = id;
  }
  return { array: `[${changed.join(",")}]`, removed, after };
}
