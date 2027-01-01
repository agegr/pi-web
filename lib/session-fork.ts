import { randomBytes, randomUUID } from "crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "fs";
import { dirname } from "path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { forkSessionName, sessionDisplayTitle } from "./session-fork-name";
import { realPathOrResolved, samePath } from "./paths";
import { scanSessionFileInfo } from "./session-list-scanner";
import { readSubagentRun } from "./subagents";
import { SIDE_SESSION_NAME } from "./session-family";
import { writeUnflushedSession } from "./session-file-write";
import { createSessionToolSelectionEntry, readSessionToolSelection } from "./session-tool-selection";
import { createSideBoundaryEntry, createSideMetadataEntry, readSideRelation, sideExecutableToolNames } from "./side-session";
import type { SessionEntry } from "./types";

/**
 * The sidebar's Fork: pi's `/clone` (a copy of the current branch, positioned
 * at its leaf) done on disk, so it never needs, starts or touches an
 * AgentSession and works while the source runs. Unlike `/clone`, the copy is
 * named: the source's title plus a short random suffix (session-fork-name.ts).
 */

export type SessionForkRefusal = "not_found" | "unsaved" | "empty" | "subagent" | "side" | "cwd-invalid" | "cwd-same";

export class SessionForkError extends Error {
  constructor(readonly code: SessionForkRefusal, message: string) {
    super(message);
    this.name = "SessionForkError";
  }
}

/** The session list's first message for a session with no user text (scanSessionFileInfo()). */
const NO_USER_TEXT = "(no messages)";

/** The tool-call ids an assistant entry is still asking for; empty for any other entry. */
function requestedToolCallIds(entry: SessionEntry | undefined): Set<string> {
  const ids = new Set<string>();
  if (!entry || entry.type !== "message" || entry.message.role !== "assistant") return ids;
  for (const block of entry.message.content) {
    if (block.type === "toolCall" && typeof block.id === "string") ids.add(block.id);
  }
  return ids;
}

function toolResultCallId(entry: SessionEntry): string | undefined {
  return entry.type === "message" && entry.message.role === "toolResult" ? entry.message.toolCallId : undefined;
}

/**
 * The recorded result of a trailing tool call, when it sits below the cut.
 *
 * A live leaf can point at an assistant message whose calls were answered
 * later on disk (a navigated branch): the copy would then end on a request
 * with no answer, and the model reads it as one. Walks the entries below
 * `tail` while they answer its calls, so the copy stops at the batch's end.
 * Undefined when nothing was recorded (a call still running): no result is
 * invented for it.
 */
function recordedToolResultId(manager: SessionManager, tail: SessionEntry | undefined): string | undefined {
  const pending = requestedToolCallIds(tail);
  if (!tail || pending.size === 0) return undefined;
  const entries = manager.getEntries();
  let parentId = tail.id;
  let cutId: string | undefined;
  while (pending.size > 0) {
    const answer = entries.find((entry) => {
      const callId = toolResultCallId(entry);
      return entry.parentId === parentId && callId !== undefined && pending.has(callId);
    });
    const callId = answer ? toolResultCallId(answer) : undefined;
    if (!answer || callId === undefined) break;
    pending.delete(callId);
    cutId = answer.id;
    parentId = answer.id;
  }
  return cutId;
}

/**
 * The title the sidebar shows for the source, read as the session list reads
 * its row: the newest `session_info` name in the file, else its first user
 * message. Null when the source has neither (shell-only, or only images from
 * its user): the list's "(no messages)" placeholder is no title to keep, and
 * the copy is left unnamed, to take its first real message as pi's `/clone`
 * would. Undefined when the file cannot be read (not written yet) or the
 * title is blank.
 */
export async function readForkSourceTitle(sourcePath: string): Promise<string | null | undefined> {
  const scanned = await scanSessionFileInfo(sourcePath);
  if (!scanned) return undefined;
  if (!scanned.name && scanned.firstMessage === NO_USER_TEXT) return null;
  return sessionDisplayTitle(scanned).trim() || undefined;
}

/**
 * Copies the branch that ends at the leaf into a new session file beside the
 * source (same directory and cwd, header `parentSession` = the source) and
 * names the copy after `sourceTitle` (readForkSourceTitle(); without one, or
 * with a blank one, after the source's id, as a row with no title shows it)
 * plus 4 random hex digits; `sourceTitle` null leaves the copy unnamed.
 * `liveLeafId` is an open wrapper's leaf (null: its leaf was reset before the
 * first entry); undefined means the file's own leaf, its last entry.
 *
 * Only entries already on disk are copied: pi appends each finished entry
 * synchronously in this process, so a run in progress contributes what it has
 * finished. A cut on an assistant message whose tool calls were answered below
 * it takes those recorded results along (recordedToolResultId()): the copy
 * must not end on a request with no answer. Opens its own SessionManager,
 * because createBranchedSession() repoints the instance it runs on: never the
 * cached reader of
 * openSessionManager() nor a wrapper's. The name is a `session_info` entry
 * appended on that instance, as a rename appends one, so only the copy gets
 * it. pi's open-time migration may rewrite an old-version source, as viewing
 * it does; the source is otherwise unchanged.
 */
export function forkSessionBranch(
  sourcePath: string,
  liveLeafId?: string | null,
  sourceTitle?: string | null,
): { sessionId: string; path: string; name: string | undefined } {
  return copySessionBranch(sourcePath, liveLeafId, (manager) => (sourceTitle === null ? undefined : forkSessionName(
    sourceTitle?.trim() || manager.getSessionId().slice(0, 12),
    randomBytes(2).toString("hex"),
    typeof manager.getHeader()?.parentSession === "string",
  )));
}

/**
 * The same copy as a side chat (ADR 0007, `lib/side-session.ts`): the metadata
 * entry goes directly after the header, where the list's bounded head read
 * finds it, with the first copied entry chained under it, and the hidden
 * boundary message goes last, as the new leaf. A parent reads its tool pin from
 * the whole file, and the copy holds one branch, so the pin is written again
 * before the boundary: one set on another branch still binds the side chat. The
 * copy is brand new and has no wrapper yet, so this is the only rewrite it ever
 * gets.
 */
export function createSideSession(
  sourcePath: string,
  liveLeafId?: string | null,
  name: string = SIDE_SESSION_NAME,
): { sessionId: string; path: string } {
  const copy = copySessionBranch(sourcePath, liveLeafId, () => name);
  const [header, first, ...rest] = readFileSync(copy.path, "utf8").trimEnd().split("\n");
  const firstEntry = JSON.parse(first) as { parentId?: string | null };
  const metadata = createSideMetadataEntry(copy.sourceSessionId, `side-${randomUUID()}`, firstEntry.parentId ?? null);
  firstEntry.parentId = metadata.id;
  const leaf = JSON.parse(rest.at(-1) ?? first) as { id: string };
  const pin = copy.toolSelection && createSessionToolSelectionEntry(copy.toolSelection, `side-tools-${randomUUID()}`, leaf.id);
  // The tools the side chat may run, so the boundary message names them
  // (its request sends the parent's full loadout instead, ADR 0007).
  const permittedTools = sideExecutableToolNames(copy.toolSelection, copy.branchSystemMessages);
  const boundary = createSideBoundaryEntry(`side-boundary-${randomUUID()}`, pin?.id ?? leaf.id, permittedTools);
  const added = [...(pin ? [pin] : []), boundary].map((entry) => JSON.stringify(entry));
  writeFileSync(copy.path, [header, JSON.stringify(metadata), JSON.stringify(firstEntry), ...rest, ...added].join("\n") + "\n", { encoding: "utf8" });
  return { sessionId: copy.sessionId, path: copy.path };
}

/**
 * pi's Fork for a session whose folder is gone (pi 1.5.2, `switchToForkedSession()`):
 * `SessionManager.forkFrom()` copies the whole file, every branch and its
 * `session_info` names, into a new session of `targetCwd`, filed under that
 * folder's session directory, header `parentSession` = the source. The source
 * stays as it was. Like the sidebar's Fork, it runs on disk with no runtime,
 * and refuses what that refuses: a subagent's or side chat's metadata would
 * fold the copy into a family it no longer belongs to. Also the row menu's
 * "Copy to another project…" (#2569), for a source whose folder is still there,
 * as `pi --fork` in another folder does. Its own folder is refused
 * (`cwd-same`): the row menu's Fork is for that.
 */
export function forkSessionIntoCwd(sourcePath: string, targetCwd: string): { sessionId: string; path: string } {
  if (!existsSync(sourcePath)) throw new SessionForkError("not_found", "Session not found");
  let isDirectory = false;
  try {
    isDirectory = statSync(targetCwd).isDirectory();
  } catch {
    // Missing or unreadable: refused below.
  }
  if (!isDirectory) throw new SessionForkError("cwd-invalid", `Directory does not exist: ${targetCwd}`);

  const source = SessionManager.open(sourcePath);
  const sourceCwd = source.getCwd();
  if (sourceCwd && samePath(realPathOrResolved(sourceCwd), realPathOrResolved(targetCwd))) {
    throw new SessionForkError("cwd-same", `The session is already in this folder: ${targetCwd}`);
  }
  const entries = source.getEntries();
  if (readSubagentRun(entries, "", sourcePath)) {
    throw new SessionForkError("subagent", "A subagent session cannot be forked");
  }
  if (readSideRelation(entries)) throw new SessionForkError("side", "A side chat cannot be forked");
  if (!entries.some((entry) => entry.type === "message")) {
    throw new SessionForkError("empty", "Nothing to fork: the session has no messages");
  }

  const fork = SessionManager.forkFrom(sourcePath, targetCwd);
  const path = fork.getSessionFile();
  if (!path || !existsSync(path)) throw new Error("Failed to fork the session");
  return { sessionId: fork.getSessionId(), path };
}

function copySessionBranch(
  sourcePath: string,
  liveLeafId: string | null | undefined,
  nameFor: (source: SessionManager) => string | undefined,
): { sessionId: string; path: string; name: string | undefined; sourceSessionId: string; toolSelection: string[] | undefined; branchSystemMessages: ReturnType<typeof collectBranchSystemMessages> } {
  const live = liveLeafId !== undefined;
  // SessionManager.open() of a missing path silently starts an empty session.
  if (!existsSync(sourcePath)) {
    throw live
      ? new SessionForkError("unsaved", "This session has not been saved yet. Send a message before forking it.")
      : new SessionForkError("not_found", "Session not found");
  }
  // The copy goes beside the source, where its family is. Since pi 1.8, open()
  // without a session directory files new sessions under the cwd's default one.
  const manager = SessionManager.open(sourcePath, dirname(sourcePath));
  const leafId = live ? liveLeafId : manager.getLeafId();
  if (!leafId) throw new SessionForkError("empty", "Nothing to fork: the session has no messages");
  // The wrapper's leaf is an entry not written yet.
  if (!manager.getEntry(leafId)) {
    throw new SessionForkError("unsaved", "This session has not been saved yet. Send a message before forking it.");
  }

  const branch = manager.getBranch(leafId);
  // A copy carrying a subagent's metadata would be read as that subagent and
  // folded, out of sight, into its parent's family.
  if (readSubagentRun(branch, "", sourcePath)) {
    throw new SessionForkError("subagent", "A subagent session cannot be forked");
  }
  // The same read for a side chat: forking it would leak its parent's context
  // into a visible session (ADR 0007; promote is the intended path).
  if (readSideRelation(branch)) {
    throw new SessionForkError("side", "A side chat cannot be forked");
  }
  if (!branch.some((entry) => entry.type === "message")) {
    throw new SessionForkError("empty", "Nothing to fork: the session has no messages");
  }

  // Read before createBranchedSession() repoints the instance to the copy.
  const name = nameFor(manager);
  const sourceSessionId = manager.getSessionId();
  const toolSelection = readSessionToolSelection(manager.getEntries());
  const branchSystemMessages = collectBranchSystemMessages(branch);
  const cutId = recordedToolResultId(manager, branch[branch.length - 1]) ?? leafId;
  const path = manager.createBranchedSession(cutId);
  // Appended to the copy's file; a shell-only copy keeps it in memory until
  // it is written below.
  if (name) manager.appendSessionInfo(name);
  if (path && !existsSync(path)) {
    // pi writes the copy only once it has a user or assistant message; a
    // shell-only branch (pi-web keeps those sessions) is written here.
    writeUnflushedSession(manager, path);
  }
  if (!path || !existsSync(path)) throw new Error("Failed to fork the session");
  return { sessionId: manager.getSessionId(), path, name, sourceSessionId, toolSelection, branchSystemMessages };
}

/** The branch's system messages: they carry the prompt and the tool loadout. */
function collectBranchSystemMessages(branch: ReturnType<SessionManager["getBranch"]>) {
  return branch.flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
}
