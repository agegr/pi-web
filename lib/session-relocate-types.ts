// Client-safe types for moving sessions between working directories and
// projects (`lib/session-relocate.ts`). Keep this file free of Node imports:
// the sidebar dialog and the server routes both read these shapes.

export type RelocateSelector =
  | { kind: "session"; id: string }
  | { kind: "project"; projectKey: string; sourceRoot?: string };

export type RelocateBlocker =
  | "running"
  | "unsaved"
  | "target-missing"
  | "target-conflict"
  | "outside-project"
  | "target-overlap"
  | "referencing-running"
  | "not-root"
  | "same-cwd"
  | "source-missing";

export interface RelocationMemberPlan {
  sessionId: string;
  kind: "root" | "subagent" | "side";
  title?: string;
  oldPath: string | null;
  oldCwd: string;
  newCwd: string | null;
  newPath: string | null;
  status: "ready" | "blocked" | "noop";
  blockers: RelocateBlocker[];
  running: boolean;
  unsaved: boolean;
}

export interface RelocationExternalReference {
  sessionId: string;
  title?: string;
  running: boolean;
  status: "ok" | "would-update" | "blocked";
}

export interface RelocationFamilyPlan {
  rootSessionId: string;
  title?: string;
  oldCwd: string;
  newCwd: string | null;
  status: "ready" | "blocked" | "noop";
  blockers: RelocateBlocker[];
  members: RelocationMemberPlan[];
  externalReferences?: RelocationExternalReference[];
  defaultSelected: boolean;
}

export interface RelocationPlan {
  sourceProjectKey?: string;
  sourceRoot?: string;
  targetCwd: string;
  targetProjectRoot: string;
  targetProjectKey: string;
  families: RelocationFamilyPlan[];
}

export interface RelocationResult {
  moved: import("./types").SessionInfo[];
  updatedReferences: string[];
  warnings: string[];
  targetCwd: string;
  targetProjectRoot: string;
  targetProjectKey: string;
  sourceProjectKey?: string;
  sourceRoot?: string;
}
