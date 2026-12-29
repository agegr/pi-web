import type { SessionInfo } from "./types";

/** The hidden message at the end of a side chat's inherited history; the chat draws its line there. */
export const SIDE_BOUNDARY_MESSAGE_TYPE = "pi-web:side-boundary";

/** Collapse a side chat's inherited parent messages by default until the user expands them. */
export function getSideChatHistoryState(
  messages: readonly { role?: string; customType?: string }[],
  hasEarlierMessages: boolean,
  expanded: boolean,
): { boundaryIndex: number; hasInherited: boolean; collapsed: boolean; displayOffset: number } {
  const boundaryIndex = messages.findIndex(
    (msg) => msg.role === "custom" && msg.customType === SIDE_BOUNDARY_MESSAGE_TYPE,
  );
  const hasInherited = boundaryIndex > 0 || (boundaryIndex === 0 && hasEarlierMessages);
  const collapsed = hasInherited && !expanded;
  return { boundaryIndex, hasInherited, collapsed, displayOffset: collapsed ? boundaryIndex : 0 };
}

/** The name a side chat starts with, until its first question replaces it. */
export const SIDE_SESSION_NAME = "Side chat";

const SIDE_NAME_MAX_LENGTH = 40;

/** Text as a side chat's name: its first line, shortened by code points so a surrogate pair is never split. */
export function sideChatNameFromText(text: string): string | null {
  const line = text.trim().split("\n")[0].trim();
  if (!line) return null;
  const points = Array.from(line);
  return points.length > SIDE_NAME_MAX_LENGTH ? `${points.slice(0, SIDE_NAME_MAX_LENGTH).join("").trimEnd()}…` : line;
}

/** A side chat's name from a message it is sent. Commands name nothing. */
export function sideChatNameFrom(message: string): string | null {
  const text = message.trim();
  return text.startsWith("/") || text.startsWith("!") ? null : sideChatNameFromText(text);
}

/** An unnamed side chat has the same number in the tab and the Agents family. */
export function sideChatTitle(session: Pick<SessionInfo, "id" | "name">, untitled: string, family: readonly SessionInfo[]): string {
  if (session.name && session.name !== SIDE_SESSION_NAME) return session.name;
  const sides = family.filter((item) => item.relation?.kind === "side")
    .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  const index = sides.findIndex((item) => item.id === session.id);
  return index < 0 ? untitled : `${untitled} ${index + 1}`;
}

/** Relation kinds that hide a session as a family member instead of a sidebar row. */
export type HiddenRelationKind = "subagent" | "side";
export type HiddenRelation = Extract<SessionInfo["relation"], { kind: HiddenRelationKind }>;

export function isHiddenRelation(relation: SessionInfo["relation"]): relation is HiddenRelation {
  return relation?.kind === "subagent" || relation?.kind === "side";
}

export interface SessionFamily {
  root: SessionInfo;
  /** Every hidden member of the family: subagent runs and side chats (ADR 0007). */
  subagents: SessionInfo[];
  latestModified: string;
}

function resolveFamilyRoots(sessions: readonly SessionInfo[]): Map<string, string | null> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const roots = new Map<string, string | null>();

  for (const session of sessions) {
    if (roots.has(session.id)) continue;

    const path: string[] = [];
    const visited = new Set<string>();
    let currentId = session.id;
    let rootId: string | null = null;

    while (true) {
      if (roots.has(currentId)) {
        rootId = roots.get(currentId) ?? null;
        break;
      }
      if (visited.has(currentId)) break;

      visited.add(currentId);
      path.push(currentId);
      const current = byId.get(currentId);
      if (!current) break;
      if (!isHiddenRelation(current.relation)) {
        rootId = current.id;
        break;
      }
      currentId = current.relation.parentSessionId;
    }

    for (const id of path) roots.set(id, rootId);
  }

  return roots;
}

/** Per list: the sidebar and the page's shell ask for the same one on every session switch. */
const familiesByList = new WeakMap<readonly SessionInfo[], SessionFamily[]>();

/** Groups visible main/fork sessions with every persisted subagent descendant. The list, once grouped, is not changed in place. */
export function listSessionFamilies(sessions: readonly SessionInfo[]): readonly SessionFamily[] {
  let families = familiesByList.get(sessions);
  if (!families) familiesByList.set(sessions, families = groupSessionFamilies(sessions));
  return families;
}

function groupSessionFamilies(sessions: readonly SessionInfo[]): SessionFamily[] {
  const rootsBySessionId = resolveFamilyRoots(sessions);
  const families = new Map<string, SessionFamily>();

  for (const session of sessions) {
    if (isHiddenRelation(session.relation)) continue;
    families.set(session.id, {
      root: session,
      subagents: [],
      latestModified: session.modified,
    });
  }

  for (const session of sessions) {
    if (!isHiddenRelation(session.relation)) continue;
    const rootId = rootsBySessionId.get(session.id);
    const family = rootId ? families.get(rootId) : undefined;
    if (!family) continue;
    family.subagents.push(session);
    if (session.modified > family.latestModified) family.latestModified = session.modified;
  }

  return [...families.values()].sort((a, b) => b.latestModified.localeCompare(a.latestModified));
}

export function getSessionFamily(
  sessions: readonly SessionInfo[],
  sessionId: string | null | undefined,
): SessionFamily | null {
  if (!sessionId) return null;
  return listSessionFamilies(sessions).find((family) => (
    family.root.id === sessionId
    || family.subagents.some((session) => session.id === sessionId)
  )) ?? null;
}

/**
 * The Agents strip under the chat toolbar (#1658): while the main chat shows a member of a
 * family other than its root, every member in creation order, so the chips never move as runs
 * start and end. On the root only while the strip is locked and the family has a member; null
 * otherwise, and while the main chat shows no family member.
 */
export function getAgentStripMembers(
  family: SessionFamily | null,
  selectedSessionId: string | null | undefined,
  locked = false,
): SessionInfo[] | null {
  if (!family || !selectedSessionId) return null;
  if (family.root.id === selectedSessionId) {
    if (!locked || family.subagents.length === 0) return null;
  } else if (!family.subagents.some((session) => session.id === selectedSessionId)) {
    return null;
  }
  return [...family.subagents].sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

/** Subagents of a family that the sidebar's running poll lists. */
export function countRunningSubagents(
  subagents: readonly SessionInfo[],
  runningSessionIds: ReadonlySet<string>,
): number {
  return subagents.filter((session) => runningSessionIds.has(session.id)).length;
}

/**
 * Whether the Agents switcher offers Delete on a family member: a side chat
 * always (its run stops with its wrapper), a subagent only once its run has
 * settled. A run still starting, queued or running is part of the parent's
 * turn, so its row shows that instead (#1893).
 */
export function canDeleteFamilyMember(session: Pick<SessionInfo, "id" | "relation">, runningSessionIds: ReadonlySet<string>): boolean {
  const relation = session.relation;
  if (relation?.kind === "side") return true;
  if (relation?.kind !== "subagent" || runningSessionIds.has(session.id)) return false;
  return relation.status !== "starting" && relation.status !== "queued" && relation.status !== "running";
}

/** The top bar's Agents badge: how many run while any does, else how many there are. */
export function getAgentsBadge(
  subagents: readonly SessionInfo[],
  runningSessionIds: ReadonlySet<string>,
): { count: number; running: boolean } {
  const running = countRunningSubagents(subagents, runningSessionIds);
  return running > 0 ? { count: running, running: true } : { count: subagents.length, running: false };
}
