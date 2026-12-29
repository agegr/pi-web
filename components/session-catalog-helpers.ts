import type { SessionInfo } from "@/lib/types";

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return sameFields(a as Record<string, unknown>, b as Record<string, unknown>, false);
}

/** Same keys with the same values; a missing key equals undefined, and `relation` is compared by its fields. */
function sameFields(a: Record<string, unknown>, b: Record<string, unknown>, deep: boolean): boolean {
  for (const key in a) if (!(deep ? sameValue(a[key], b[key]) : Object.is(a[key], b[key]))) return false;
  for (const key in b) if (!(key in a) && b[key] !== undefined) return false;
  return true;
}

/** Two rows that show the same: the one on screen keeps its identity, so nothing re-renders for it. */
export function sameCatalogRow(a: SessionInfo, b: SessionInfo): boolean {
  return a === b || sameFields(a as unknown as Record<string, unknown>, b as unknown as Record<string, unknown>, true);
}

/** What a `?since=` answer adds to its rows: `sessions` then holds only those added or changed. */
export interface CatalogDelta {
  removedIds: readonly string[];
  /** The id each row comes right after in the list, null for the first. */
  afterIds: readonly (string | null)[];
}

/**
 * The list a session-list answer leaves: `rows` is the whole list, or with `delta` the rows added
 * or changed since `previous`. A row equal to the one in `previous` stays that object, and an
 * unchanged list stays `previous` itself, so a reload another session caused renders nothing for
 * this one.
 */
export function applyCatalogAnswer(previous: SessionInfo[], rows: SessionInfo[], delta?: CatalogDelta): SessionInfo[] {
  const byId = new Map(previous.map((session) => [session.id, session]));
  const keep = (row: SessionInfo) => {
    const current = byId.get(row.id);
    return current && sameCatalogRow(current, row) ? current : row;
  };
  let next: SessionInfo[];
  if (delta) {
    const gone = new Set([...delta.removedIds, ...rows.map((row) => row.id)]);
    const following = new Map(rows.map((row, index) => [delta.afterIds[index], keep(row)]));
    next = [];
    const addFollowing = (id: string | null) => {
      for (let row = following.get(id); row; row = following.get(row.id)) next.push(row);
    };
    addFollowing(null);
    for (const session of previous) {
      if (gone.has(session.id)) continue;
      next.push(session);
      addFollowing(session.id);
    }
  } else next = rows.map(keep);
  return next.length === previous.length && next.every((row, index) => row === previous[index]) ? previous : next;
}

/**
 * Overlay a catalogue row onto the session already on screen.
 *
 * Catalogue rows omit optional keys instead of setting them to undefined, so a
 * plain spread can never clear one that stopped being true: a hydrated row drops
 * `detailsPending`, a session that left a worktree drops `branch`/`isWorktree`,
 * and a fork whose parent went away drops `relation`. Reset those from the
 * refreshed row explicitly. Locally applied fields such as an auto-generated
 * title still survive until the next listing carries them.
 */
export function mergeCatalogRow(current: SessionInfo, refreshed: SessionInfo): SessionInfo {
  const merged = {
    ...current,
    ...refreshed,
    detailsPending: refreshed.detailsPending,
    relation: refreshed.relation,
    branch: refreshed.branch,
    isWorktree: refreshed.isWorktree,
  };
  // Unchanged, the open chat's session stays the same object and the chat does not re-render.
  return sameCatalogRow(current, merged) ? current : merged;
}

/**
 * Decides whether running sessions missing from the catalog require a reload.
 *
 * While the initial `?summary=1` fetch is still in flight (`loading === true`),
 * `allSessions` is still empty: triggering `loadSessions()` on the first
 * `/api/agent/running` poll would supersede the fast summary with a full
 * `/api/sessions` scan. Once `loading` flips to false, we inspect all
 * currently running sessions once (catching any that started after the
 * summary snapshot), then only newly-running sessions thereafter.
 */
export function checkUnlistedRunningSessions(options: {
  loading: boolean;
  checkedAfterInitialLoad: boolean;
  runningSessionIds: ReadonlySet<string>;
  newlyRunningSessionIds: readonly string[];
  listedSessionIds: ReadonlySet<string>;
}): { shouldReload: boolean; nextCheckedAfterInitialLoad: boolean } {
  if (options.loading) {
    return { shouldReload: false, nextCheckedAfterInitialLoad: options.checkedAfterInitialLoad };
  }
  const candidates = options.checkedAfterInitialLoad
    ? options.newlyRunningSessionIds
    : options.runningSessionIds;
  for (const id of candidates) {
    if (!options.listedSessionIds.has(id)) {
      return { shouldReload: true, nextCheckedAfterInitialLoad: true };
    }
  }
  return { shouldReload: false, nextCheckedAfterInitialLoad: true };
}
