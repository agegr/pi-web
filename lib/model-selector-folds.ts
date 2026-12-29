import { getBrowserStorage } from "./browser-storage";

/** The provider ids folded in the model selector, kept per browser (best effort) and shared by every selector. */
const STORAGE_KEY = "pi-web:model-selector-folded";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function loadFoldedProviders(storage: StorageLike | null = getBrowserStorage()): Set<string> {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** Changes that provider alone in what is saved: a selector may show the current model's provider open though it is saved as folded. */
export function saveProviderFolded(provider: string, folded: boolean, storage: StorageLike | null = getBrowserStorage()): void {
  const saved = loadFoldedProviders(storage);
  if (folded) saved.add(provider);
  else saved.delete(provider);
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify([...saved]));
  } catch {
    // Persistence is best-effort.
  }
}
