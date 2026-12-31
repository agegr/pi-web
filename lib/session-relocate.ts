/**
 * Active session relocation: move a session (and its subagent/side-chat
 * family) or every session of a project to another existing folder.
 *
 * The session keeps its id and history: its JSONL header `cwd` is rewritten
 * and the file moves to the target cwd's default session directory. Entries
 * stay byte-for-byte unchanged except for an optional hidden `custom_message`
 * note (`display: false`) telling the model where the session now lives.
 * Parent-session references pointing at moved files are rewritten too.
 */

import { randomUUID } from "crypto";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from "fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { writeSessionFileAtomicSync } from "./atomic-file";
import { allowFileRoot } from "./file-access";
import { samePath } from "./paths";
import { projectIdentityKey } from "./project-identity";
import { getRpcSession, getRpcSessionInfos, type AgentSessionWrapper } from "./rpc-manager";
import { attachSessionProjectInfo, cacheSessionPath, invalidateSessionListCache, invalidateSessionManagerCache, invalidateSessionPathCache, listAllSessions, mergeSessionLists, readSessionInfo } from "./session-reader";
import { sessionPathKey } from "./session-path";
import { SUBAGENT_META_TYPE } from "./subagents";
import { transferProjectUiState } from "./session-ui-state";
import { invalidateProjectCache, resolveProject } from "./worktree";
import type { SessionHeader, SessionInfo } from "./types";
import type {
  RelocateBlocker,
  RelocateSelector,
  RelocationExternalReference,
  RelocationFamilyPlan,
  RelocationMemberPlan,
  RelocationPlan,
  RelocationResult,
} from "./session-relocate-types";
import { errorMessage } from "./errors";

export type {
  RelocateBlocker,
  RelocateSelector,
  RelocationExternalReference,
  RelocationFamilyPlan,
  RelocationMemberPlan,
  RelocationPlan,
  RelocationResult,
} from "./session-relocate-types";

export const RELOCATE_NOTE_TYPE = "pi-web:project-relocated";

export class SessionRelocateError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly extra: { plan?: RelocationPlan; runningIds?: string[] } = {},
  ) {
    super(message);
    this.name = "SessionRelocateError";
  }
}

interface RelocateCatalogue {
  sessions: SessionInfo[];
  byId: Map<string, SessionInfo>;
  childrenByParent: Map<string, string[]>;
}

function uniqueBlockers(blockers: RelocateBlocker[]): RelocateBlocker[] {
  return [...new Set(blockers)];
}

function addChild(map: Map<string, string[]>, parentId: string, childId: string): void {
  const children = map.get(parentId) ?? [];
  if (!children.includes(childId)) children.push(childId);
  map.set(parentId, children);
}

function isHiddenRelation(relation: SessionInfo["relation"]): boolean {
  return relation?.kind === "subagent" || relation?.kind === "side";
}

function hiddenParentId(session: SessionInfo): string | null {
  const relation = session.relation;
  return relation && (relation.kind === "subagent" || relation.kind === "side") ? relation.parentSessionId : null;
}

function normalizeTargetCwd(raw: unknown): string {
  if (typeof raw !== "string") throw new SessionRelocateError("cwd-invalid", 400, "cwd is required");
  const trimmed = raw.trim();
  if (!trimmed || !isAbsolute(trimmed)) {
    throw new SessionRelocateError("cwd-invalid", 400, "cwd must be an absolute path");
  }
  const target = resolve(trimmed);
  let isDirectory = false;
  try {
    isDirectory = statSync(target).isDirectory();
  } catch {
    // Reported below as one typed refusal.
  }
  if (!isDirectory) {
    throw new SessionRelocateError("cwd-invalid", 400, `Directory does not exist: ${trimmed}`);
  }
  return target;
}

function isRunningorStarting(sessionId: string): boolean {
  const wrapper = getRpcSession(sessionId);
  if (wrapper && typeof wrapper.isRunning === "function" && wrapper.isRunning()) return true;
  if (globalThis.__piStartLocks?.has(sessionId)) return true;
  if (globalThis.__piStartingManagers?.has(sessionId)) return true;
  return false;
}

async function collectCatalogue(): Promise<RelocateCatalogue> {
  const persisted = await listAllSessions({ force: true });
  const supplemental = await attachSessionProjectInfo(getRpcSessionInfos({ includeTransient: true }));
  const sessions = mergeSessionLists(persisted, supplemental);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const childrenByParent = new Map<string, string[]>();
  for (const session of sessions) {
    const parentId = hiddenParentId(session);
    if (parentId) addChild(childrenByParent, parentId, session.id);
  }
  return { sessions, byId, childrenByParent };
}

function familyMemberIds(rootId: string, catalogue: RelocateCatalogue): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const child of catalogue.childrenByParent.get(id) ?? []) visit(child);
    ids.push(id);
  };
  visit(rootId);
  return ids;
}

function isWithinRoot(root: string, candidate: string): boolean {
  if (samePath(root, candidate)) return true;
  const rel = relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function mapProjectCwd(oldCwd: string, sourceRoot: string, targetCwd: string): string | null {
  if (!oldCwd) return null;
  if (samePath(oldCwd, sourceRoot)) return targetCwd;
  const rel = relative(sourceRoot, oldCwd);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return join(targetCwd, rel);
}

function sessionFilePath(session: SessionInfo): string | null {
  const wrapper = getRpcSession(session.id);
  const path = (wrapper?.sessionFile || session.path || "").trim();
  return path || null;
}

function targetSessionPath(newCwd: string, oldPath: string): string {
  // SessionManager.create() computes the default session dir for the cwd
  // without writing anything (no mkdir until the first persistence).
  const dir = SessionManager.create(newCwd).getSessionDir();
  return join(dir, basename(oldPath));
}

function externalReferencesFor(familyIds: Set<string>, catalogue: RelocateCatalogue): RelocationExternalReference[] {
  const refs: RelocationExternalReference[] = [];
  for (const session of catalogue.sessions) {
    if (familyIds.has(session.id)) continue;
    const parentId = hiddenParentId(session) ?? session.parentSessionId;
    if (!parentId || !familyIds.has(parentId)) continue;
    const running = isRunningorStarting(session.id);
    refs.push({
      sessionId: session.id,
      ...(session.name || session.firstMessage
        ? { title: session.name || session.firstMessage }
        : {}),
      running,
      status: running ? "blocked" : "would-update",
    });
  }
  return refs;
}

function familyPlan(
  root: SessionInfo,
  selector: RelocateSelector,
  planBase: { sourceRoot?: string; targetCwd: string },
  catalogue: RelocateCatalogue,
): RelocationFamilyPlan {
  const memberIds = familyMemberIds(root.id, catalogue);
  // familyMemberIds returns children-first for the shutdown order; put root first for display.
  const orderedIds = [root.id, ...memberIds.filter((id) => id !== root.id)];
  const familyIds = new Set(orderedIds);
  const mappedRootCwd = selector.kind === "project" && planBase.sourceRoot
    ? mapProjectCwd(root.cwd, planBase.sourceRoot, planBase.targetCwd)
    : planBase.targetCwd;
  const targetDirectoryExists = (() => {
    if (!mappedRootCwd) return false;
    try { return statSync(mappedRootCwd).isDirectory(); } catch { return false; }
  })();
  const externalReferences = externalReferencesFor(familyIds, catalogue);
  const referencingRunning = externalReferences.some((ref) => ref.running);

  const members: RelocationMemberPlan[] = orderedIds.map((id, index) => {
    const session = catalogue.byId.get(id);
    const kind: RelocationMemberPlan["kind"] = index === 0
      ? "root"
      : session?.relation?.kind === "side" ? "side" : "subagent";
    const oldCwd = session?.cwd ?? root.cwd;
    const oldPath = session ? sessionFilePath(session) : null;
    const blockers: RelocateBlocker[] = [];
    const unsaved = Boolean(!session || session.transient || !oldPath);
    const running = isRunningorStarting(id);
    if (unsaved) {
      blockers.push("unsaved");
    } else if (!existsSync(oldPath!)) {
      blockers.push("source-missing");
    }
    if (running) blockers.push("running");
    const newCwd = mappedRootCwd;
    if (!newCwd) blockers.push("outside-project");
    if (newCwd && !targetDirectoryExists) blockers.push("target-missing");
    const noop = Boolean(newCwd && samePath(oldCwd, newCwd));
    let newPath: string | null = null;
    if (newCwd && oldPath) {
      newPath = noop ? oldPath : targetSessionPath(newCwd, oldPath);
      if (!noop && existsSync(newPath) && sessionPathKey(newPath) !== sessionPathKey(oldPath)) {
        blockers.push("target-conflict");
      }
    }
    const unique = uniqueBlockers(blockers);
    const status: RelocationMemberPlan["status"] = unique.length > 0
      ? "blocked"
      : noop ? "noop" : "ready";
    return {
      sessionId: id,
      kind,
      ...(session?.name || session?.firstMessage ? { title: session.name || session.firstMessage } : {}),
      oldPath,
      oldCwd,
      newCwd,
      newPath,
      status,
      blockers: unique,
      running,
      unsaved,
    };
  });

  const familyBlockers = uniqueBlockers([
    ...members.flatMap((member) => member.blockers),
    ...(referencingRunning ? ["referencing-running" as const] : []),
  ]);
  const anyMoved = members.some((member) => member.status === "ready");
  const status: RelocationFamilyPlan["status"] = familyBlockers.length > 0
    ? "blocked"
    : anyMoved ? "ready" : "noop";
  return {
    rootSessionId: root.id,
    ...(root.name || root.firstMessage ? { title: root.name || root.firstMessage } : {}),
    oldCwd: root.cwd,
    newCwd: mappedRootCwd,
    status,
    blockers: familyBlockers,
    members,
    ...(externalReferences.length > 0 ? { externalReferences } : {}),
    defaultSelected: status === "ready",
  };
}

function validateSelector(raw: unknown): RelocateSelector {
  if (!raw || typeof raw !== "object") {
    throw new SessionRelocateError("invalid-request", 400, "selector is required");
  }
  const selector = raw as { kind?: unknown; id?: unknown; projectKey?: unknown; sourceRoot?: unknown };
  if (selector.kind === "session" && typeof selector.id === "string" && selector.id.trim()) {
    return { kind: "session", id: selector.id.trim() };
  }
  if (selector.kind === "project" && typeof selector.projectKey === "string" && selector.projectKey.trim()) {
    return {
      kind: "project",
      projectKey: selector.projectKey.trim(),
      ...(typeof selector.sourceRoot === "string" && selector.sourceRoot.trim() ? { sourceRoot: selector.sourceRoot.trim() } : {}),
    };
  }
  throw new SessionRelocateError("invalid-request", 400, "selector must name a session or project");
}

export async function previewRelocation(rawSelector: unknown, rawCwd: unknown): Promise<RelocationPlan> {
  const selector = validateSelector(rawSelector);
  const targetCwd = normalizeTargetCwd(rawCwd);
  const catalogue = await collectCatalogue();
  let roots: SessionInfo[];
  let sourceRoot: string | undefined;
  let sourceProjectKey: string | undefined;

  if (selector.kind === "session") {
    const session = catalogue.byId.get(selector.id);
    if (!session) throw new SessionRelocateError("not_found", 404, "Session not found");
    if (isHiddenRelation(session.relation)) {
      throw new SessionRelocateError("family-member", 409, "Move the session’s root session instead");
    }
    roots = [session];
  } else {
    const matched = catalogue.sessions.filter((session) => session.projectKey === selector.projectKey);
    const rootMatched = matched.filter((session) => !isHiddenRelation(session.relation));
    if (rootMatched.length === 0) {
      throw new SessionRelocateError("project-not-found", 404, "Project not found");
    }
    const derivedRoot = rootMatched.find((session) => session.projectRoot)?.projectRoot
      ?? matched.find((session) => session.projectRoot)?.projectRoot
      ?? selector.sourceRoot
      ?? rootMatched[0].projectRoot
      ?? rootMatched[0].cwd;
    sourceProjectKey = selector.projectKey;
    sourceRoot = derivedRoot;
    roots = rootMatched;
    if (
      samePath(targetCwd, sourceRoot)
      || isWithinRoot(sourceRoot, targetCwd)
      || isWithinRoot(targetCwd, sourceRoot)
    ) {
      throw new SessionRelocateError("target-overlap", 400, "The target folder overlaps this project");
    }
  }

  // Target info is resolved after overlap checks: same-key worktrees are allowed.
  const targetProject = await resolveProject(targetCwd);
  const targetProjectRoot = targetProject.projectRoot;
  const targetProjectKey = projectIdentityKey(targetProjectRoot);

  const families = roots.map((root) => familyPlan(root, selector, { sourceRoot, targetCwd }, catalogue));
  return {
    ...(sourceProjectKey ? { sourceProjectKey } : {}),
    ...(sourceRoot ? { sourceRoot } : {}),
    targetCwd,
    targetProjectRoot,
    targetProjectKey,
    families,
  };
}

function noteContent(oldCwd: string, newCwd: string): string {
  return [
    "[Pi Web] This session was moved from working directory:",
    oldCwd,
    "to:",
    newCwd,
    "Messages, tool calls and tool results before this note were produced in the old directory; paths they mention refer to that location unless stated otherwise. From this point on, the working directory is the new directory. Do not assume the old path exists.",
  ].join("\n");
}

function parseHeaderLine(line: string): SessionHeader | null {
  try {
    const parsed = JSON.parse(line.replace(/\r$/, "")) as SessionHeader;
    return parsed && parsed.type === "session" ? parsed : null;
  } catch {
    return null;
  }
}

function buildRelocatedContent(
  original: string,
  oldCwd: string,
  newCwd: string,
  includeNote: boolean,
): string {
  const rawLines = original.split("\n");
  const hadTrailingNewline = rawLines.at(-1) === "";
  const lines = hadTrailingNewline ? rawLines.slice(0, -1) : rawLines;
  if (lines.length === 0) throw new Error("The session file is empty");
  const header = parseHeaderLine(lines[0]);
  if (!header || typeof header.id !== "string") throw new Error("The session file has no session header");
  const ids = new Set<string>();
  let leafId: string | null = null;
  for (let index = 1; index < lines.length; index += 1) {
    try {
      const entry = JSON.parse(lines[index].replace(/\r$/, "")) as { id?: unknown };
      if (typeof entry.id === "string" && entry.id) {
        ids.add(entry.id);
        leafId = entry.id;
      }
    } catch {
      // Malformed lines stay as they are; they do not name the leaf.
    }
  }
  lines[0] = JSON.stringify({ ...header, cwd: newCwd });
  if (includeNote) {
    let entryId = randomUUID();
    while (ids.has(entryId)) entryId = randomUUID();
    const entry = {
      type: "custom_message" as const,
      customType: RELOCATE_NOTE_TYPE,
      content: noteContent(oldCwd, newCwd),
      display: false,
      id: entryId,
      parentId: leafId,
      timestamp: new Date().toISOString(),
    };
    lines.push(JSON.stringify(entry));
  }
  return lines.join("\n") + (hadTrailingNewline || includeNote ? "\n" : "");
}

interface ReferenceRewriteContext {
  pathKeyToNewPath: Map<string, string>;
}

function rewriteReferencesInContent(content: string, context: ReferenceRewriteContext): { content: string; changed: boolean } {
  const rawLines = content.split("\n");
  const hadTrailingNewline = rawLines.at(-1) === "";
  const lines = hadTrailingNewline ? rawLines.slice(0, -1) : rawLines;
  let changed = false;
  if (lines.length === 0) return { content, changed };
  const header = parseHeaderLine(lines[0]);
  if (header && typeof header.parentSession === "string") {
    const replacement = context.pathKeyToNewPath.get(sessionPathKey(header.parentSession));
    if (replacement && replacement !== header.parentSession) {
      lines[0] = JSON.stringify({ ...header, parentSession: replacement });
      changed = true;
    }
  }
  for (let index = 1; index < lines.length; index += 1) {
    let entry: { type?: unknown; customType?: unknown; data?: unknown };
    try {
      entry = JSON.parse(lines[index].replace(/\r$/, "")) as typeof entry;
    } catch {
      continue;
    }
    if (
      entry.type !== "custom"
      || entry.customType !== SUBAGENT_META_TYPE
      || typeof entry.data !== "object"
      || entry.data === null
      || Array.isArray(entry.data)
    ) continue;
    const data = entry.data as { parentSessionPath?: unknown };
    if (typeof data.parentSessionPath !== "string") continue;
    const replacement = context.pathKeyToNewPath.get(sessionPathKey(data.parentSessionPath));
    if (!replacement || replacement === data.parentSessionPath) continue;
    entry.data = { ...(entry.data as Record<string, unknown>), parentSessionPath: replacement };
    lines[index] = JSON.stringify(entry);
    changed = true;
  }
  if (!changed) return { content, changed: false };
  return { content: lines.join("\n") + (hadTrailingNewline ? "\n" : ""), changed: true };
}

function isLiveWrapper(sessionId: string): AgentSessionWrapper | undefined {
  const wrapper = getRpcSession(sessionId);
  return wrapper && typeof wrapper.isAlive === "function" && wrapper.isAlive() ? wrapper : undefined;
}

export async function executeRelocation(input: {
  selector: unknown;
  cwd: unknown;
  rootSessionIds: unknown;
  includeNote?: unknown;
}): Promise<RelocationResult> {
  const selector = validateSelector(input.selector);
  const targetCwd = normalizeTargetCwd(input.cwd);
  if (!Array.isArray(input.rootSessionIds) || input.rootSessionIds.some((id) => typeof id !== "string" || !id.trim())) {
    throw new SessionRelocateError("invalid-request", 400, "rootSessionIds must be a list of session ids");
  }
  if (typeof input.includeNote !== "undefined" && typeof input.includeNote !== "boolean") {
    throw new SessionRelocateError("invalid-request", 400, "includeNote must be a boolean");
  }
  const includeNote = input.includeNote === true;
  const rootSessionIds = [...new Set((input.rootSessionIds as string[]).map((id) => id.trim()))];
  if (rootSessionIds.length === 0) {
    throw new SessionRelocateError("invalid-request", 400, "Select at least one session");
  }

  let plan = await previewRelocation(selector, targetCwd);
  const selectedSet = new Set(rootSessionIds);
  const selectedFamilies = plan.families.filter((family) => selectedSet.has(family.rootSessionId));
  if (selectedFamilies.length !== rootSessionIds.length) {
    throw new SessionRelocateError("plan-changed", 409, "The sessions changed; review the list and try again", { plan });
  }
  if (selectedFamilies.some((family) => family.status === "blocked")) {
    throw new SessionRelocateError("plan-changed", 409, "The sessions changed; review the list and try again", { plan });
  }

  const readyFamilies = selectedFamilies.filter((family) => family.status === "ready");
  const membersToMove = readyFamilies.flatMap((family) => family.members);
  const actualMembers = membersToMove.filter((member) => member.status === "ready");
  if (actualMembers.length === 0) {
    // Only no-op selections: nothing changes on disk or in project state.
    const movedRows: SessionInfo[] = [];
    for (const family of selectedFamilies) {
      for (const member of family.members) {
        if (member.oldPath && existsSync(member.oldPath)) {
          const row = await readSessionInfo(member.oldPath);
          if (row) movedRows.push(row);
        }
      }
    }
    return {
      moved: movedRows,
      updatedReferences: [],
      warnings: [],
      targetCwd,
      targetProjectRoot: plan.targetProjectRoot,
      targetProjectKey: plan.targetProjectKey,
      ...(plan.sourceProjectKey ? { sourceProjectKey: plan.sourceProjectKey } : {}),
      ...(plan.sourceRoot ? { sourceRoot: plan.sourceRoot } : {}),
    };
  }

  // Any session that started running since the preview invalidates the plan before we touch disk.
  const externalIds = [...new Set(selectedFamilies.flatMap((family) => (family.externalReferences ?? []).map((ref) => ref.sessionId)))];
  const touchIds = [...new Set([...actualMembers.map((member) => member.sessionId), ...externalIds])];
  if (touchIds.some((id) => isRunningorStarting(id))) {
    plan = await previewRelocation(selector, targetCwd);
    throw new SessionRelocateError("plan-changed", 409, "A session started running; review the list and try again", { plan });
  }

  // Remember the full catalogue before moving files, for parent-reference updates.
  const catalogueBefore = await collectCatalogue();
  const sourcePathsBefore = new Map<string, string>();
  for (const id of touchIds) {
    const session = catalogueBefore.byId.get(id);
    const path = session ? sessionFilePath(session) : getRpcSession(id)?.sessionFile ?? null;
    if (path) sourcePathsBefore.set(id, path);
  }

  // Close idle wrappers (children before roots) so shutdown hooks append before we read.
  const shutdownOrder: string[] = [];
  for (const family of readyFamilies) {
    const members = family.members.filter((member) => member.status === "ready");
    for (const member of [...members].reverse()) shutdownOrder.push(member.sessionId);
  }
  for (const id of externalIds) shutdownOrder.push(id);
  const shutDown = new Set<string>();
  for (const id of shutdownOrder) {
    if (shutDown.has(id)) continue;
    const wrapper = isLiveWrapper(id);
    if (wrapper) {
      await wrapper.shutdown();
      shutDown.add(id);
      const path = sourcePathsBefore.get(id) ?? wrapper.sessionFile;
      if (path) invalidateSessionManagerCache(path);
    }
  }

  // Preflight all file contents and target destinations before any write.
  interface PreparedMove {
    member: RelocationMemberPlan;
    oldPath: string;
    newPath: string;
    newCwd: string;
    sourceContent: string;
    targetContent: string;
    alreadyMoved: boolean;
  }
  const prepared: PreparedMove[] = [];
  const plannedNewPaths = new Set<string>();
  for (const member of actualMembers) {
    if (!member.oldPath || !member.newPath || !member.newCwd) {
      throw new SessionRelocateError("plan-changed", 409, "The migration plan is incomplete", { plan });
    }
    if (!existsSync(member.oldPath)) {
      plan = await previewRelocation(selector, targetCwd);
      throw new SessionRelocateError("plan-changed", 409, "A session file disappeared; review the list and try again", { plan });
    }
    const sourceContent = readFileSync(member.oldPath, "utf8");
    const sourceHeader = parseHeaderLine(sourceContent.split("\n")[0]);
    if (!sourceHeader || sourceHeader.id !== member.sessionId) {
      throw new SessionRelocateError("plan-changed", 409, "A session file changed; review the list and try again", { plan });
    }
    const targetContent = buildRelocatedContent(sourceContent, sourceHeader.cwd || member.oldCwd, member.newCwd, includeNote);
    let alreadyMoved = false;
    if (existsSync(member.newPath)) {
      if (sessionPathKey(member.newPath) === sessionPathKey(member.oldPath)) {
        alreadyMoved = true;
      } else {
        const existing = readFileSync(member.newPath, "utf8");
        if (existing === targetContent) alreadyMoved = true;
        else {
          throw new SessionRelocateError("plan-changed", 409, "A session file already exists at the target", { plan });
        }
      }
    }
    const key = sessionPathKey(member.newPath);
    if (plannedNewPaths.has(key) && !alreadyMoved) {
      throw new SessionRelocateError("plan-changed", 409, "Two sessions resolve to the same target file", { plan });
    }
    plannedNewPaths.add(key);
    prepared.push({
      member,
      oldPath: member.oldPath,
      newPath: member.newPath,
      newCwd: member.newCwd,
      sourceContent,
      targetContent,
      alreadyMoved,
    });
  }

  // Write each target atomically, then remove its old file.
  const movedById = new Map<string, string>();
  const oldPathToNewPath = new Map<string, string>();
  for (const move of prepared) {
    if (!existsSync(move.oldPath)) {
      plan = await previewRelocation(selector, targetCwd);
      throw new SessionRelocateError("plan-changed", 409, "A session file disappeared while moving", { plan });
    }
    const current = readFileSync(move.oldPath, "utf8");
    if (current !== move.sourceContent) {
      throw new SessionRelocateError("conflict", 409, "A session file changed while moving");
    }
    mkdirSync(dirname(move.newPath), { recursive: true });
    if (!move.alreadyMoved) {
      writeSessionFileAtomicSync(move.newPath, move.targetContent);
    }
    if (sessionPathKey(move.oldPath) !== sessionPathKey(move.newPath)) {
      unlinkSync(move.oldPath);
    }
    movedById.set(move.member.sessionId, move.newPath);
    oldPathToNewPath.set(sessionPathKey(move.oldPath), move.newPath);
    invalidateSessionPathCache(move.member.sessionId);
    cacheSessionPath(move.member.sessionId, move.newPath);
    invalidateSessionManagerCache(move.oldPath);
    invalidateSessionManagerCache(move.newPath);
  }

  // Rewrite parent-session references (fork headers and subagent metadata) to the new paths.
  const referenceContext: ReferenceRewriteContext = { pathKeyToNewPath: oldPathToNewPath };
  const updatedReferences: string[] = [];
  const warnings: string[] = [];
  const candidatePaths = new Set<string>();
  for (const session of catalogueBefore.sessions) {
    if (movedById.has(session.id)) {
      candidatePaths.add(movedById.get(session.id)!);
      continue;
    }
    const path = sourcePathsBefore.get(session.id) ?? session.path;
    if (path && existsSync(path)) candidatePaths.add(path);
  }
  for (const id of externalIds) {
    const path = sourcePathsBefore.get(id) ?? getRpcSession(id)?.sessionFile ?? catalogueBefore.byId.get(id)?.path;
    if (path && existsSync(path)) candidatePaths.add(path);
  }
  for (const path of candidatePaths) {
    try {
      const content = readFileSync(path, "utf8");
      const rewritten = rewriteReferencesInContent(content, referenceContext);
      if (!rewritten.changed) continue;
      writeSessionFileAtomicSync(path, rewritten.content);
      invalidateSessionManagerCache(path);
      updatedReferences.push(path);
    } catch (error) {
      warnings.push(`Couldn't update session references in ${path}: ${errorMessage(error)}`);
    }
  }

  // Caches, allowed roots and project grouping.
  invalidateSessionListCache();
  invalidateProjectCache();
  const targetCwds = new Set<string>([targetCwd, ...prepared.map((move) => move.newCwd)]);
  for (const cwd of targetCwds) {
    allowFileRoot(cwd);
  }

  // Transfer the old project's display state only once this request moved something
  // and the old project has no sessions left.
  if (selector.kind === "project" && plan.sourceProjectKey && plan.sourceProjectKey !== plan.targetProjectKey) {
    try {
      const after = await listAllSessions({ force: true });
      const remaining = after.filter((session) => session.projectKey === plan.sourceProjectKey);
      if (remaining.length === 0) {
        await transferProjectUiState({
          fromKey: plan.sourceProjectKey,
          fromRoot: plan.sourceRoot ?? targetCwd,
          toKey: plan.targetProjectKey,
          toRoot: plan.targetProjectRoot,
        });
      }
    } catch (error) {
      warnings.push(`Couldn't transfer project settings: ${errorMessage(error)}`);
    }
  }

  const moved: SessionInfo[] = [];
  for (const move of prepared) {
    const info = await readSessionInfo(move.newPath);
    if (info) moved.push(info);
  }
  moved.sort((a, b) => a.id.localeCompare(b.id));

  invalidateSessionListCache();
  return {
    moved,
    updatedReferences,
    warnings,
    targetCwd,
    targetProjectRoot: plan.targetProjectRoot,
    targetProjectKey: plan.targetProjectKey,
    ...(plan.sourceProjectKey ? { sourceProjectKey: plan.sourceProjectKey } : {}),
    ...(plan.sourceRoot ? { sourceRoot: plan.sourceRoot } : {}),
  };
}
