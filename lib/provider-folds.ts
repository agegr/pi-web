import { getBrowserStorage } from "./browser-storage";

/**
 * The provider ids folded in a list of models, kept per browser (best effort). Every model
 * selector shares one list; Settings › Models has its own, as it is there to edit providers.
 */
const STORAGE_KEYS = {
  selector: "pi-web:model-selector-folded",
  settings: "pi-web:models-settings-folded",
} as const;

type FoldList = keyof typeof STORAGE_KEYS;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export interface ProviderFoldChanges {
  /** Saved providers moved to a new id (`from -> to`). */
  renames?: Iterable<{ from: string; to: string }>;
  /** Deleted or newly added custom provider ids that start open. */
  cleared?: Iterable<string>;
}

export function loadFoldedProviders(list: FoldList, storage: StorageLike | null = getBrowserStorage()): Set<string> {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(STORAGE_KEYS[list]) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveFoldedProviders(list: FoldList, folded: Iterable<string>, storage: StorageLike | null = getBrowserStorage()): void {
  try {
    storage?.setItem(STORAGE_KEYS[list], JSON.stringify([...new Set(folded)]));
  } catch {
    // Persistence is best-effort.
  }
}

/** Changes that provider alone in what is saved: a selector may show the current model's provider open though it is saved as folded. */
export function saveProviderFolded(list: FoldList, provider: string, folded: boolean, storage: StorageLike | null = getBrowserStorage()): void {
  const saved = loadFoldedProviders(list, storage);
  if (folded) saved.add(provider);
  else saved.delete(provider);
  saveFoldedProviders(list, saved, storage);
}

/** Moves folds across provider renames (including swaps) and drops deleted or newly added custom provider ids. */
export function updateFoldedProviders(folded: ReadonlySet<string>, { renames = [], cleared = [] }: ProviderFoldChanges): Set<string> {
  const moves = [...renames];
  const next = new Set(folded);
  for (const id of cleared) next.delete(id);
  for (const { from, to } of moves) {
    next.delete(from);
    next.delete(to);
  }
  for (const { from, to } of moves) {
    if (folded.has(from)) next.add(to);
  }
  return next;
}

export function syncProviderFolds(list: FoldList, changes: ProviderFoldChanges, storage: StorageLike | null = getBrowserStorage()): void {
  const moves = changes.renames ? [...changes.renames] : [];
  const cleared = changes.cleared ? [...changes.cleared] : [];
  if (moves.length === 0 && cleared.length === 0) return;
  saveFoldedProviders(list, updateFoldedProviders(loadFoldedProviders(list, storage), { renames: moves, cleared }), storage);
}
