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

export function loadFoldedProviders(list: FoldList, storage: StorageLike | null = getBrowserStorage()): Set<string> {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(STORAGE_KEYS[list]) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** Changes that provider alone in what is saved: a selector may show the current model's provider open though it is saved as folded. */
export function saveProviderFolded(list: FoldList, provider: string, folded: boolean, storage: StorageLike | null = getBrowserStorage()): void {
  const saved = loadFoldedProviders(list, storage);
  if (folded) saved.add(provider);
  else saved.delete(provider);
  try {
    storage?.setItem(STORAGE_KEYS[list], JSON.stringify([...saved]));
  } catch {
    // Persistence is best-effort.
  }
}
