import { useSyncExternalStore } from "react";
import { richResponsesEnabled, subscribeRichResponses } from "@/lib/rich-prompt-preference";

/** The browser-local Rich responses switch, shared by every component and tab. */
export function useRichResponses(): boolean {
  return useSyncExternalStore(subscribeRichResponses, richResponsesEnabled, () => false);
}
