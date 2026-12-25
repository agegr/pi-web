import type { DebugClientSession } from "./debug-types";
import type { PlanReviewSummary } from "./agent-events";
import type { SessionStatsInfo } from "./pi-types";
import type { EntryLabels } from "./entry-labels";
import type { ToolEntry } from "./tool-presets";
import type { SessionTreeNode } from "./types";

/** The context window's use, as the toolbar shows it. */
export interface ChatContextUsage {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
}

/** What the page's toolbar shows of the main chat. */
export interface ChatToolbarState {
  branchTree: SessionTreeNode[];
  branchActiveLeafId: string | null;
  /** pi's entry labels, shown on the branch rows that hold their entries. */
  branchLabels: EntryLabels | undefined;
  /** A run, `!` command or compaction is under way: the branch navigator does not switch. */
  branchSwitchLocked: boolean;
  systemPrompt: string | null;
  systemTools: ToolEntry[] | null;
  /** The system prompt and tools are being loaded for the toolbar's panel. */
  systemInfoLoading: boolean;
  sessionStats: SessionStatsInfo | null;
  contextUsage: ChatContextUsage | null;
  /** The chat has at least one turn the phone's minimap can list. */
  hasTurns: boolean;
  /** The open Plannotator plan review announced by the chat's stream. */
  planReview: PlanReviewSummary | null;
}

/** What the toolbar asks of the chat. */
export interface ChatToolbarActions {
  changeLeaf(leafId: string | null): void;
  /** Starts the session if it has to, and loads its system prompt and tools. */
  loadSystemInfo(): Promise<void>;
  /** The debug panel's read of the chat's stream and lease. */
  readDebugSnapshot(): DebugClientSession;
  /** Opens (or re-selects) the right panel's plan-review tab (registered by AppShell). */
  openPlanReviewTab(): void;
}

/**
 * The main chat's side of the page's toolbar (the branch navigator, the system prompt and tools
 * panels, session info and usage, the debug panel), handed to AppShell once: the chat sets the
 * state as it changes and its actions as they are made; the toolbar subscribes to the state and
 * calls the actions. One per chat, which remounts per session, so a new session's toolbar
 * starts empty.
 */
export interface ChatToolbarFeed {
  subscribe(listener: () => void): () => void;
  getState(): ChatToolbarState;
  /** The chat's side: its values as they change. */
  set(patch: Partial<Omit<ChatToolbarState, "systemInfoLoading">>): void;
  setActions(actions: Partial<ChatToolbarActions>): void;
  /** The toolbar's side. */
  changeLeaf(leafId: string | null): void;
  /** Loads the system prompt and tools unless a load is under way; `systemInfoLoading` while it runs. */
  loadSystemInfo(): void;
  /** Opens the plan-review tab the reader dismissed while its review is still open. */
  openPlanReviewTab(): void;
  readonly debugSnapshotReader: (() => DebugClientSession) | null;
  /** An auto-named session's title, shown in Session info until the chat's stats next change. */
  renameSession(sessionId: string, name: string): void;
}

export const EMPTY_CHAT_TOOLBAR_STATE: ChatToolbarState = {
  branchTree: [],
  branchActiveLeafId: null,
  branchLabels: undefined,
  branchSwitchLocked: false,
  systemPrompt: null,
  systemTools: null,
  systemInfoLoading: false,
  sessionStats: null,
  contextUsage: null,
  hasTurns: false,
  planReview: null,
};

export function createChatToolbarFeed(): ChatToolbarFeed {
  let state = EMPTY_CHAT_TOOLBAR_STATE;
  let actions: Partial<ChatToolbarActions> = {};
  // A load's end clears `systemInfoLoading` only if no later load or loader replaced it.
  let systemInfoLoadId = 0;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<ChatToolbarState>) => {
    const keys = Object.keys(patch) as Array<keyof ChatToolbarState>;
    if (keys.every((key) => Object.is(state[key], patch[key]))) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getState: () => state,
    set(patch) {
      // The prompt arriving is the load's answer.
      update("systemPrompt" in patch ? { ...patch, systemInfoLoading: false } : patch);
    },
    setActions(next) {
      if ("loadSystemInfo" in next && next.loadSystemInfo !== actions.loadSystemInfo) {
        systemInfoLoadId += 1;
        update({ systemInfoLoading: false });
      }
      actions = { ...actions, ...next };
    },
    changeLeaf(leafId) {
      actions.changeLeaf?.(leafId);
    },
    loadSystemInfo() {
      const load = actions.loadSystemInfo;
      if (state.systemInfoLoading || !load) return;
      const loadId = ++systemInfoLoadId;
      update({ systemInfoLoading: true });
      void load().catch((error) => {
        console.error("Failed to load system information:", error);
      }).finally(() => {
        if (systemInfoLoadId === loadId) update({ systemInfoLoading: false });
      });
    },
    openPlanReviewTab() {
      actions.openPlanReviewTab?.();
    },
    get debugSnapshotReader() {
      return actions.readDebugSnapshot ?? null;
    },
    renameSession(sessionId, name) {
      const stats = state.sessionStats;
      if (stats?.sessionId === sessionId) update({ sessionStats: { ...stats, sessionName: name } });
    },
  };
}
