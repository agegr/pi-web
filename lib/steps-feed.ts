import type { ReactNode } from "react";
import type { StreamingStore } from "./streaming-message";
import type { CacheMissSummary } from "./transcript-notices";

/** One turn's process details, built by the chat and drawn by the side panel's steps tab. */
export interface ProcessStepTurn {
  /** The anchor's entry id, or its render key while the turn is still live. */
  id: string;
  /** The anchor prompt's first line, for the turn switch (empty when it has none). */
  label: string;
  messageCount: number;
  toolCallCount: number;
  durationMs?: number;
  cost?: number;
  cacheMisses?: CacheMissSummary;
  running: boolean;
  /** Read by the mounted pane only, without redrawing the transcript per chunk. */
  streamingStore?: StreamingStore;
  /** The turn's process rows, rendered by the chat so the pane shows the same cards. */
  content: ReactNode;
}

export interface StepsSnapshot {
  turns: readonly ProcessStepTurn[];
}

export const EMPTY_STEPS_SNAPSHOT: StepsSnapshot = { turns: [] };

/** The main chat's steps, handed to the right panel's steps tab (like LongLivedUiFeed). */
export interface StepsFeed {
  subscribe(listener: () => void): () => void;
  getSnapshot(): StepsSnapshot;
  /** Called after each chat render; the pane that listens redraws with the turns. */
  set(turns: readonly ProcessStepTurn[]): void;
}

export function createStepsFeed(): StepsFeed {
  let snapshot = EMPTY_STEPS_SNAPSHOT;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    set(turns) {
      if (turns.length === 0 && snapshot.turns.length === 0) return;
      snapshot = { turns };
      listeners.forEach((listener) => listener());
    },
  };
}
