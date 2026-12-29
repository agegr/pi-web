import { useState, useSyncExternalStore } from "react";
import { hasSessionBranches } from "@/components/BranchNavigator";
import { EMPTY_CHAT_TOOLBAR_STATE, type ChatToolbarFeed, type ChatToolbarState } from "@/lib/chat-toolbar-feed";
import type { SessionTreeNode } from "@/lib/types";

const subscribeToNothing = () => () => {};

/**
 * A reader of one part of the toolbar state: the same value again while `equal` holds, so a
 * `useSyncExternalStore` on it renders only when that part changes.
 */
export function chatToolbarSelector<T>(select: (state: ChatToolbarState) => T, equal: (a: T, b: T) => boolean): (state: ChatToolbarState) => T {
  let last: { state: ChatToolbarState; value: T } | null = null;
  return (state) => {
    if (last?.state === state) return last.value;
    const value = select(state);
    last = { state, value: last && equal(last.value, value) ? last.value : value };
    return last.value;
  };
}

/** One part of the feed's state, re-rendering only when it changes. `select` and `equal` must not change. */
export function useChatToolbarSlice<T>(feed: ChatToolbarFeed | null, select: (state: ChatToolbarState) => T, equal: (a: T, b: T) => boolean): T {
  const [read] = useState(() => chatToolbarSelector(select, equal));
  return useSyncExternalStore(
    feed?.subscribe ?? subscribeToNothing,
    () => read(feed?.getState() ?? EMPTY_CHAT_TOOLBAR_STATE),
    () => read(EMPTY_CHAT_TOOLBAR_STATE),
  );
}

const sameState = (a: ChatToolbarState, b: ChatToolbarState) => a === b;
const wholeState = (state: ChatToolbarState) => state;

/** The whole state: for the small parts of the toolbar that show the figures of each message. */
export function useChatToolbarState(feed: ChatToolbarFeed | null): ChatToolbarState {
  return useChatToolbarSlice(feed, wholeState, sameState);
}

/** What the page shell itself shows of the toolbar: nothing of it changes with each message. */
export interface ChatToolbarShell {
  hasBranchTree: boolean;
  hasBranches: boolean;
  hasUserMessages: boolean;
  hasTurns: boolean;
  systemPrompt: string | null;
  systemTools: ChatToolbarState["systemTools"];
  systemInfoLoading: boolean;
}

const branchesOf = new WeakMap<SessionTreeNode[], boolean>();

export function selectChatToolbarShell(state: ChatToolbarState): ChatToolbarShell {
  let hasBranches = branchesOf.get(state.branchTree);
  if (hasBranches === undefined) {
    hasBranches = hasSessionBranches(state.branchTree);
    branchesOf.set(state.branchTree, hasBranches);
  }
  return {
    hasBranchTree: state.branchTree.length > 0,
    hasBranches,
    hasUserMessages: (state.sessionStats?.userMessages ?? 0) > 0,
    hasTurns: state.hasTurns,
    systemPrompt: state.systemPrompt,
    systemTools: state.systemTools,
    systemInfoLoading: state.systemInfoLoading,
  };
}

export function sameChatToolbarShell(a: ChatToolbarShell, b: ChatToolbarShell): boolean {
  return (Object.keys(a) as Array<keyof ChatToolbarShell>).every((key) => Object.is(a[key], b[key]));
}
