import { getBrowserStorage } from "./browser-storage";

/**
 * Rich responses is a browser-local choice: the server never reads it. A page
 * sends the capability flag only while this browser has opted in.
 */
export const RICH_RESPONSES_STORAGE_KEY = "pi-web:rich-responses";
export const RICH_RESPONSES_DEFAULT = false;

let value: boolean | null = null;
// A choice the browser could not save still applies for this page; an older
// stored value must not replace it.
let unsaved = false;
const listeners = new Set<() => void>();

export function parseRichResponses(raw: string | null): boolean {
  return raw === "true" || raw === "1";
}

function readStored(): boolean {
  const storage = getBrowserStorage();
  if (!storage) return RICH_RESPONSES_DEFAULT;
  try {
    return parseRichResponses(storage.getItem(RICH_RESPONSES_STORAGE_KEY));
  } catch {
    return RICH_RESPONSES_DEFAULT;
  }
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== RICH_RESPONSES_STORAGE_KEY) return;
  unsaved = false;
  const next = readStored();
  if (next === value) return;
  value = next;
  notify();
}

/** Whether rich responses is on for this browser; false on the server and when storage is blocked. */
export function richResponsesEnabled(): boolean {
  if (typeof window === "undefined") return RICH_RESPONSES_DEFAULT;
  if (value === null) value = readStored();
  else if (!unsaved) {
    // Read storage again so direct readers (send, debugger) see a change even
    // before a storage listener or event reaches this page.
    const next = readStored();
    if (next !== value) value = next;
  }
  return value;
}

export function setRichResponsesEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  const next = enabled === true;
  if (next === richResponsesEnabled()) return;
  value = next;
  const storage = getBrowserStorage();
  if (storage) {
    try {
      storage.setItem(RICH_RESPONSES_STORAGE_KEY, String(next));
      unsaved = false;
    } catch {
      unsaved = true;
    }
  } else {
    unsaved = true;
  }
  notify();
}

export function subscribeRichResponses(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  if (!unsaved) {
    const next = readStored();
    if (next !== value) value = next;
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}
