import type { SessionInfo } from "@/lib/types";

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
  return {
    ...current,
    ...refreshed,
    detailsPending: refreshed.detailsPending,
    relation: refreshed.relation,
    branch: refreshed.branch,
    isWorktree: refreshed.isWorktree,
  };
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
