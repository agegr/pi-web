import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { missingCwdFromBody } from "@/lib/missing-cwd";
import type { WorktreeChoice } from "@/lib/new-session-context";
import { loadNonGitCwds, rememberCwdGitStatus } from "@/lib/sidebar-prefs";

// The sidebar cwd's project and worktree listing from `/api/worktrees`: which
// project holds the cwd, its worktrees, the checkout the cwd is in, whether the
// cwd is no place for a new session (its folder gone, or a removed worktree's
// folder left standing), and the folders known to sit outside any git repository.

export interface WorktreeListing {
  /** The cwd this data was fetched for — guards against stale responses */
  forCwd: string;
  projectRoot: string;
  /** Stable server-computed identity; never derive OS path semantics here. */
  projectKey: string;
  isGit: boolean;
  /** False when forCwd is a repo subdirectory — the switcher is hidden there
   *  because subdir sessions keep their own project identity */
  isTopLevel: boolean;
  /** Canonical path of the checkout containing forCwd, resolved server-side. */
  currentWorktreePath: string | null;
  worktrees: WorktreeChoice[];
}

interface WorktreeListingBody {
  projectRoot?: string;
  projectKey?: string;
  isGit?: boolean;
  isTopLevel?: boolean;
  currentWorktreePath?: string | null;
  worktrees?: WorktreeChoice[];
  removedWorktree?: boolean;
  error?: string;
}

/** Lists `selectedCwd`'s worktrees again whenever it or `refreshKey` changes. */
export function useWorktreeListing(selectedCwd: string | null, refreshKey: number | undefined) {
  const [worktreeState, setWorktreeState] = useState<WorktreeListing | null>(null);
  const [worktreeLoadingCwd, setWorktreeLoadingCwd] = useState<string | null>(null);
  /**
   * The cwd whose worktree listing answered that its folder is gone, or that
   * it is a removed worktree whose folder still stands: no place for a new session.
   */
  const [removedCwd, setRemovedCwd] = useState<string | null>(null);
  // Folders the listing last found outside any git repository, loaded from
  // the browser's memory of them (after a reload too: the default dated
  // folder is one) on the first client render: while one is listed, no
  // "checking" box shows only to go and widen the project box. The server's
  // render reads none; the box shows only once a listing starts, client-side.
  const nonGitCwdsRef = useRef<Set<string> | null>(null);
  nonGitCwdsRef.current ??= new Set(loadNonGitCwds());
  const [reloadKey, setReloadKey] = useState(0);

  useLayoutEffect(() => {
    if (!selectedCwd) {
      setWorktreeState(null);
      setWorktreeLoadingCwd(null);
      return;
    }
    let cancelled = false;
    setWorktreeLoadingCwd(selectedCwd);
    fetch(`/api/worktrees?cwd=${encodeURIComponent(selectedCwd)}`)
      .then((r) => r.json())
      .then((d: WorktreeListingBody) => {
        if (cancelled) return;
        setWorktreeLoadingCwd(null);
        setRemovedCwd(missingCwdFromBody(d) === selectedCwd || d.removedWorktree === true ? selectedCwd : null);
        if (d.error || !d.projectRoot) {
          setWorktreeState(null);
          return;
        }
        if (d.isGit) nonGitCwdsRef.current?.delete(selectedCwd);
        else nonGitCwdsRef.current?.add(selectedCwd);
        rememberCwdGitStatus(selectedCwd, Boolean(d.isGit));
        setWorktreeState({
          forCwd: selectedCwd,
          projectRoot: d.projectRoot,
          projectKey: d.projectKey ?? d.projectRoot,
          isGit: d.isGit ?? false,
          isTopLevel: d.isTopLevel ?? false,
          currentWorktreePath: d.currentWorktreePath ?? null,
          worktrees: d.worktrees ?? [],
        });
      })
      .catch(() => {
        if (!cancelled) {
          setWorktreeLoadingCwd(null);
          setWorktreeState(null);
        }
      });
    return () => { cancelled = true; };
  }, [selectedCwd, reloadKey, refreshKey]);

  const reloadWorktrees = useCallback(() => setReloadKey((k) => k + 1), []);

  /** Lists a worktree just created in `projectKey` before the reload answers. */
  const addListedWorktree = useCallback((projectKey: string, worktree: WorktreeChoice) => {
    setWorktreeState((prev) => (prev && prev.projectKey === projectKey && !prev.worktrees.some((listed) => listed.path === worktree.path)
      ? { ...prev, worktrees: [...prev.worktrees, worktree] }
      : prev));
  }, []);

  // Prefer an exact UI selection while a refetch is in flight. Once the
  // response catches up, the server-resolved path handles Windows case and
  // separator differences without teaching the browser OS path semantics.
  const currentWorktree = worktreeState
    ? worktreeState.worktrees.find((worktree) => worktree.path === selectedCwd)
      ?? (worktreeState.forCwd === selectedCwd && worktreeState.currentWorktreePath
        ? worktreeState.worktrees.find((worktree) => worktree.path === worktreeState.currentWorktreePath)
        : undefined)
      ?? worktreeState.worktrees.find((worktree) => worktree.isMain)
    : undefined;
  const currentWorktreePath = currentWorktree?.path ?? null;

  return {
    worktreeState,
    worktreeLoadingCwd,
    removedCwd,
    nonGitCwdsRef,
    currentWorktreePath,
    reloadWorktrees,
    addListedWorktree,
  };
}
