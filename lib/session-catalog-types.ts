import type { SessionInfo } from "./types";
import type { SessionUiState } from "./session-ui-state-shared";

/** The sidebar's first-paint payload: the session summary list plus who is running. */
export interface SessionCatalogPayload {
  sessions: SessionInfo[];
  sessionListVersion: number;
  runningSessionIds: string[];
  awaitingInputSessionIds: string[];
  completionNotificationSuppressedSessionIds: string[];
}

/** Server-rendered sidebar state, handed to the client so rows paint with the HTML. */
export interface InitialSidebarData {
  catalog: SessionCatalogPayload;
  uiState: SessionUiState;
}
