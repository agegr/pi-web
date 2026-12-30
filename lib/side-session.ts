/**
 * Side chats (ADR 0007): a focused detour beside the main chat. A side chat is
 * a normal session forked from a parent's active tip (`createSideSession()` in
 * `lib/session-fork.ts`) with three differences, all decided here: a
 * `pi-web:side` entry hides it in its parent's family, and a hidden message
 * marks where the inherited history ends. Its request sends the parent's
 * full tool list (so its prompt prefix matches the parent's and reuses the
 * parent's cache) but runs only the parent's read-mostly built-in tools,
 * enforced at call time by the policy extension in `lib/side-tool-policy.ts`.
 * It loads pi-web's `codemode` built-in as its parent does, so a Code mode
 * parent's declarations stay the same too. The prompt is not touched, so
 * providers with native mid-conversation updates keep the cached prefix.
 */

import { getCurrentTools } from "@earendil-works/pi-ai";
import { SIDE_BOUNDARY_MESSAGE_TYPE } from "./session-family";
import { foldSessionEntries, type FoldableSession } from "./session-entry-fold";
import type { SessionEntry } from "./types";

export const SIDE_META_TYPE = "pi-web:side";

/**
 * The tools a side chat may run of its parent's. Its request still names the
 * parent's full loadout (sideRequestToolNames) to keep the prompt cache warm;
 * the policy extension in `lib/side-tool-policy.ts` blocks calls to the rest.
 */
export const SIDE_TOOLS: readonly string[] = ["read", "bash", "powershell", "grep", "find", "ls"];

/**
 * Code mode runs in a side chat when its parent ran it: its scripts call tools through
 * pi's tool pipeline, so the policy blocks a script's calls to the others as it blocks
 * direct ones. Under `codemode.mode: "only"` it is the model's only way to reach them.
 */
const CODEMODE_TOOL = "codemode";

/** What pi's default tools leave when a parent recorded no tools (older transcripts). */
const SIDE_FALLBACK_TOOLS: readonly string[] = ["read", "bash"];

/**
 * What the model reads at the end of the inherited history. pi sends a custom
 * message as a user turn, on every provider, at its place in the conversation:
 * a system prompt cannot say where a side chat starts on a model that folds
 * updates into the head. So it has to say it is not the user speaking.
 */
export const SIDE_BOUNDARY_TEXT = "[Side chat] This is a note from the app, not from the user. Everything above is inherited from a parent session as background, frozen when this side chat started. It is not your current task, and work left unfinished in it is not yours to continue. Only messages after this note are active.";

/**
 * The note, naming the tools the side chat runs. The request carries the
 * parent's full tool list, so the model sees tools that are not available
 * here; the note says which run.
 */
export function sideBoundaryText(permittedTools: readonly string[]): string {
  return permittedTools.length > 0
    ? `${SIDE_BOUNDARY_TEXT} Your tool list also includes the parent session's tools; in this side chat only ${permittedTools.join(", ")} run, and calls to the others${permittedTools.includes(CODEMODE_TOOL) ? ", from codemode scripts too," : ""} are rejected.`
    : SIDE_BOUNDARY_TEXT;
}

type SideMetadata = { version: 1; parentSessionId: string; createdAt: string };

function isSideMarker(item: SessionEntry) {
  return item.type === "custom" && item.customType === SIDE_META_TYPE;
}

function parseSideMetadata(entry: SessionEntry | undefined): SideMetadata | null {
  if (entry?.type !== "custom" || typeof entry.data !== "object" || entry.data === null) return null;
  const data = entry.data as Partial<SideMetadata>;
  if (data.version !== 1 || typeof data.parentSessionId !== "string" || typeof data.createdAt !== "string") return null;
  return data as SideMetadata;
}

/** A side chat's parent, from its metadata entry; null when the entries hold none. */
export function readSideRelation(entries: readonly SessionEntry[]): { parentSessionId: string } | null {
  const data = parseSideMetadata(entries.find(isSideMarker));
  return data ? { parentSessionId: data.parentSessionId } : null;
}

/** Whether any entry is a side metadata entry, valid or not: a broken one must never reopen with full tools. */
export function hasSideMetadata(entries: readonly SessionEntry[]): boolean {
  return entries.some(isSideMarker);
}

/** The metadata entry a new side chat carries, to be written directly after its header. */
export function createSideMetadataEntry(parentSessionId: string, id: string, parentId: string | null) {
  const timestamp = new Date().toISOString();
  return {
    type: "custom",
    customType: SIDE_META_TYPE,
    data: { version: 1, parentSessionId, createdAt: timestamp } satisfies SideMetadata,
    id,
    parentId,
    timestamp,
  };
}

/** The hidden message a new side chat ends its inherited history with. */
export function createSideBoundaryEntry(id: string, parentId: string, permittedTools: readonly string[] = []) {
  return {
    type: "custom_message",
    customType: SIDE_BOUNDARY_MESSAGE_TYPE,
    content: sideBoundaryText(permittedTools),
    display: false,
    id,
    parentId,
    timestamp: new Date().toISOString(),
  };
}

/**
 * The entries a side chat added itself: inherited ones are older than its
 * creation. Usage is counted on these, or the parent's would count twice.
 */
export function sideOwnEntries<T extends SessionEntry>(entries: readonly T[]): readonly T[] {
  const createdAt = parseSideMetadata(entries.find(isSideMarker))?.createdAt;
  return createdAt ? entries.filter((entry) => (entry.timestamp ?? "") > createdAt) : entries;
}

interface SideMarkerState {
  // undefined until the first marker, null if that marker was malformed.
  metadata?: SideMetadata | null;
}

const markers = new WeakMap<object, { count: number; last: SessionEntry | undefined; state: SideMarkerState }>();

/** Like sideOwnEntries, but without searching the whole file for a marker on every poll. */
export function liveSideCreatedAt(manager: FoldableSession<SessionEntry>): string | undefined {
  const state = foldSessionEntries(manager, markers, (): SideMarkerState => ({}), (state, entry) => {
    if (state.metadata === undefined && isSideMarker(entry)) state.metadata = parseSideMetadata(entry);
  });
  return state.metadata?.createdAt || undefined;
}

/**
 * The tools a side chat's request names: the loadout pi recorded on the
 * branch, unchanged, so the request's tool list matches what the parent last
 * sent and the parent's prompt prefix, cache included, is reused. A pin is not
 * that list: pi-web carries extension tools beside a pin's coding tools, and a
 * pin set after the branch point never reached the branch. The pin is the
 * answer only when nothing was recorded; `undefined` when neither is there
 * (older transcripts): pi's default loadout then, which is what the parent ran.
 * What runs is `sideExecutableToolNames()`, where the pin does win.
 */
export function sideRequestToolNames(
  pinned: readonly string[] | undefined,
  systemMessages: Parameters<typeof getCurrentTools>[0],
): readonly string[] | undefined {
  const recorded = systemMessages.length > 0 ? getCurrentTools(systemMessages).map((tool) => tool.name) : undefined;
  return recorded ?? pinned;
}

/**
 * The tools a side chat may run of that loadout: it, cut down to `SIDE_TOOLS`,
 * and `codemode` when the parent's recorded loadout has it and its scripts have
 * one of those to call. The policy extension in `lib/side-tool-policy.ts`
 * enforces this at call time, scripts' calls included, and sideBoundaryText()
 * names it in the boundary message. Never more than the parent had, so a
 * Read-only parent stays without a shell.
 */
export function sideExecutableToolNames(
  pinned: readonly string[] | undefined,
  systemMessages: Parameters<typeof getCurrentTools>[0],
): string[] {
  const recorded = systemMessages.length > 0 ? getCurrentTools(systemMessages).map((tool) => tool.name) : undefined;
  const runnable = (pinned ?? recorded ?? SIDE_FALLBACK_TOOLS).filter((name) => SIDE_TOOLS.includes(name));
  return runnable.length > 0 && recorded?.includes(CODEMODE_TOOL) ? [...runnable, CODEMODE_TOOL] : runnable;
}
