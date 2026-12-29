import { createStoredChoice } from "./useStoredChoice";

const choice = createStoredChoice("pi-fold-completed-steps", (raw) => raw === "on" ? "on" : "off", "off");

export function useFoldCompletedSteps(): boolean {
  return choice.use() === "on";
}

export function setFoldCompletedSteps(enabled: boolean): void {
  choice.set(enabled ? "on" : "off");
}
