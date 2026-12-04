import { useCallback, useSyncExternalStore } from "react";
import type { FileViewerDisplayMode } from "./file-viewer-state";

/**
 * The file viewer's unsaved edits (ADR 0009), one per file path, for the life
 * of the page. They live here rather than in the viewer so a viewer that
 * remounts keeps its draft: a tab the kept-tabs limit unmounted, a workspace
 * switched away and back, a link that reopened the tab. Nothing is persisted:
 * a reload asks first while a draft holds changes, then drops it.
 */
export interface FileDraft {
  /**
   * The textarea's text. Written in place on every input, without a new
   * object or a notification, so typing re-renders nothing.
   */
  text: string;
  /** The text the editor started from, to tell whether anything changed. */
  original: string;
  /** SHA-256 of the file bytes the editor started from: the save's `base`. */
  base: string;
  /** The view to return to once editing ends. */
  returnMode: FileViewerDisplayMode;
  /** Bumped when the draft is replaced, so an uncontrolled textarea remounts. */
  revision: number;
  /** The last save found the file changed on disk. */
  conflict: boolean;
}

const drafts = new Map<string, FileDraft>();
const listeners = new Set<() => void>();
let revision = 0;

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isFileDraftDirty(draft: FileDraft | undefined): boolean {
  return draft !== undefined && draft.text !== draft.original;
}

export function getFileDraft(filePath: string): FileDraft | undefined {
  return drafts.get(filePath);
}

export function hasUnsavedFileDraft(filePath: string): boolean {
  return isFileDraftDirty(drafts.get(filePath));
}

/** Starts (or restarts, from the file as it is now) editing `filePath`. */
export function startFileDraft(
  filePath: string,
  draft: Pick<FileDraft, "text" | "base" | "returnMode">,
): void {
  drafts.set(filePath, { ...draft, original: draft.text, revision: ++revision, conflict: false });
  notify();
}

export function endFileDraft(filePath: string): void {
  if (drafts.delete(filePath)) notify();
}

/** The textarea's new text: listeners hear of it only when the draft turns dirty or clean. */
export function setFileDraftText(filePath: string, text: string): void {
  const draft = drafts.get(filePath);
  if (!draft || draft.text === text) return;
  const wasDirty = isFileDraftDirty(draft);
  draft.text = text;
  if (wasDirty !== isFileDraftDirty(draft)) {
    // A new object, so a snapshot comparison sees the dirty state change.
    drafts.set(filePath, { ...draft });
    notify();
  }
}

/**
 * The draft of `filePath` while it is still the one with this `revision`. A
 * save or a reload answers the draft it was started from: by then that draft
 * may have ended and another begun for the same path, which the answer must
 * not touch. Typing and a rebase keep the revision; only a new draft bumps it.
 */
export function getFileDraftRevision(filePath: string, revision: number): FileDraft | undefined {
  const draft = drafts.get(filePath);
  return draft?.revision === revision ? draft : undefined;
}

/**
 * The draft with this `revision` and the path it is at now. Revisions are unique on the page,
 * and a rename keeps a draft's (moveFileDrafts): a save answers its draft through this, since
 * the file may have been renamed, and its tab moved to another viewer, while the save ran.
 */
export function findFileDraft(revision: number): { filePath: string; draft: FileDraft } | undefined {
  for (const [filePath, draft] of drafts) {
    if (draft.revision === revision) return { filePath, draft };
  }
  return undefined;
}

/**
 * What a save that succeeded means for the draft it was sent from (`revision`, which sent
 * `text`), wherever that draft is now: `gone` (cancelled, or replaced by a new draft), `done`
 * (nothing typed since: editing ends), or `typed` (typed on during the save: editing goes on
 * from the saved text, rebaseFileDraft). `filePath` is where the draft is now, which a rename
 * during the save made another than the one the save wrote.
 */
export function fileDraftAfterSave(
  revision: number,
  text: string,
): { kind: "gone" } | { kind: "done" | "typed"; filePath: string } {
  const sent = findFileDraft(revision);
  if (!sent) return { kind: "gone" };
  return { kind: sent.draft.text === text ? "done" : "typed", filePath: sent.filePath };
}

/**
 * A save wrote `original` and the file now hashes to `base`, while the draft
 * had moved on (typing during the save): editing goes on from the saved text,
 * the textarea untouched. Only for the draft the save was started from, at
 * whatever path it is now.
 */
export function rebaseFileDraft(revision: number, original: string, base: string): void {
  const sent = findFileDraft(revision);
  if (!sent) return;
  drafts.set(sent.filePath, { ...sent.draft, original, base, conflict: false });
  notify();
}

/** The save started from this draft (at whatever path it is now) found the file changed on disk. */
export function markFileDraftConflict(revision: number): void {
  const sent = findFileDraft(revision);
  if (!sent || sent.draft.conflict) return;
  drafts.set(sent.filePath, { ...sent.draft, conflict: true });
  notify();
}

/** The explorer moved or renamed entries: drafts follow (`target` maps a path, null when unaffected). */
export function moveFileDrafts(target: (filePath: string) => string | null): void {
  let changed = false;
  for (const [filePath, draft] of [...drafts]) {
    const next = target(filePath);
    if (next === null || next === filePath) continue;
    drafts.delete(filePath);
    drafts.set(next, draft);
    changed = true;
  }
  if (changed) notify();
}

/** The explorer deleted entries: their drafts go with them. */
export function dropFileDrafts(matches: (filePath: string) => boolean): void {
  let changed = false;
  for (const filePath of [...drafts.keys()]) {
    if (!matches(filePath)) continue;
    drafts.delete(filePath);
    changed = true;
  }
  if (changed) notify();
}

/** The draft of `filePath`, re-rendering when it starts, ends, turns dirty or clean, or conflicts. */
export function useFileDraft(filePath: string): FileDraft | undefined {
  const read = useCallback(() => drafts.get(filePath), [filePath]);
  return useSyncExternalStore(subscribe, read, () => undefined);
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (event) => {
    for (const draft of drafts.values()) {
      if (!isFileDraftDirty(draft)) continue;
      event.preventDefault();
      // Older Safari and Chrome ask only when returnValue is set.
      event.returnValue = "";
      return;
    }
  });
}
