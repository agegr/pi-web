import { createStoredChoice } from "./useStoredChoice";

/** Where a turn's process details open: inline in the transcript, or in a right-panel tab. */
export type ProcessDetailsPlacement = "inline" | "panel";

export const PROCESS_DETAILS_PLACEMENT_STORAGE_KEY = "pi-web:process-details-placement";
export const PROCESS_DETAILS_PLACEMENT_DEFAULT: ProcessDetailsPlacement = "inline";

export function parseProcessDetailsPlacement(raw: string | null): ProcessDetailsPlacement {
  return raw === "panel" ? "panel" : PROCESS_DETAILS_PLACEMENT_DEFAULT;
}

const placement = createStoredChoice(
  PROCESS_DETAILS_PLACEMENT_STORAGE_KEY,
  parseProcessDetailsPlacement,
  PROCESS_DETAILS_PLACEMENT_DEFAULT,
);

export function setProcessDetailsPlacement(next: ProcessDetailsPlacement): void {
  placement.set(next);
}

export function useProcessDetailsPlacement(): ProcessDetailsPlacement {
  return placement.use();
}
