/**
 * The session sidebar's popup menus as items: labels, icons by name, counts,
 * disabled states and the order they come in, with each item's action passed
 * in. Pure, so the rules (Move up/down within a band, the fold items'
 * disabled states, a delete question's notes) are testable without React;
 * `SessionSidebar` puts the icons in (`SidebarMenuIcon` names one) and hands
 * the items to `SidebarMenu`. What a session row offers is
 * `sessionMenuEntries()` (lib/sidebar-actions.ts); this labels it.
 */

import type { MessageKey, Translate } from "./i18n/types";
import { adjacentProjectMove, isGroupExpanded, type SessionRowContext, type SidebarFamilyStatus, type SidebarProject } from "./session-tree";
import type { ProjectMovePosition } from "./session-ui-state-shared";
import { projectNameMenuEntries, sessionMenuEntries, type SessionMenuActionId } from "./sidebar-actions";

/** An item's icon, by name: the sidebar draws it (components/SidebarIcons.tsx). */
export type SidebarMenuIcon =
  | "open-new-tab"
  | "message"
  | "copy"
  | "pin"
  | "pin-off"
  | "pencil"
  | "fork"
  | "dot-outline"
  | "dot"
  | "archive"
  | "restore"
  | "trash"
  | "folder"
  | "folder-open"
  | "file"
  | "chevron"
  | "chevron-up"
  | "chevron-down";

/** What an item's action is told (`SidebarMenuSelectEvent`). */
export interface SidebarMenuSelect {
  shiftKey: boolean;
  keepOpen(): void;
}

/** A menu item as `SidebarMenuItem` takes it, its icon named. */
export type SidebarMenuEntry =
  | {
      type: "item";
      id: string;
      label: string;
      icon: SidebarMenuIcon;
      shortcut?: string;
      /** Tooltip: a project's full path. */
      title?: string;
      /** A choice, with a check mark or an empty slot instead of the icon; enough of them get a filter field. */
      checked?: boolean;
      danger?: boolean;
      disabled?: boolean;
      disabledReason?: string;
      onSelect: (event: SidebarMenuSelect) => void;
    }
  | { type: "separator"; id: string };

/** The archive bar's deletes: every archived session, or those archived over 30 days ago. */
export type ArchiveDeleteScope = "all" | "old";

const SESSION_ACTION_LABEL_KEYS: Record<SessionMenuActionId, MessageKey> = {
  "open-new-tab": "sidebar.openInNewTab",
  "insert-into-chat": "sidebar.insertIntoChat",
  "copy-id": "session.copyId",
  pin: "sidebar.pin",
  unpin: "sidebar.unpin",
  rename: "sidebar.rename",
  fork: "sidebar.fork",
  "copy-to-project": "sidebar.copyToProject",
  "mark-read": "sidebar.markRead",
  "mark-unread": "sidebar.markUnread",
  archive: "sidebar.archive",
  unarchive: "sidebar.unarchive",
  delete: "sidebar.delete",
};

const SESSION_ACTION_ICONS: Record<SessionMenuActionId, SidebarMenuIcon> = {
  "open-new-tab": "open-new-tab",
  "insert-into-chat": "message",
  "copy-id": "copy",
  pin: "pin",
  unpin: "pin-off",
  rename: "pencil",
  fork: "fork",
  "copy-to-project": "folder",
  "mark-read": "dot-outline",
  "mark-unread": "dot",
  archive: "archive",
  unarchive: "restore",
  delete: "trash",
};

/**
 * A session row's menu (`sessionMenuEntries()`), labelled. Delete asks
 * first (its "…"), unless Shift was held, and Copy to another project keeps
 * the menu open for its projects: `run` gets the event.
 */
export function sessionMenuItems(
  row: { context: SessionRowContext; status: SidebarFamilyStatus },
  t: Translate,
  run: (id: SessionMenuActionId, event: SidebarMenuSelect) => void,
): SidebarMenuEntry[] {
  return sessionMenuEntries(row.context, row.status).map((entry, index): SidebarMenuEntry => {
    if (entry.kind === "separator") return { type: "separator", id: `separator-${index}` };
    const label = t(SESSION_ACTION_LABEL_KEYS[entry.id]);
    return {
      type: "item",
      id: entry.id,
      label: entry.id === "delete" ? `${label}…` : label,
      icon: SESSION_ACTION_ICONS[entry.id],
      shortcut: entry.shortcut,
      danger: entry.id === "delete",
      disabled: entry.disabledReason !== undefined,
      disabledReason: entry.disabledReason === "running" ? t("sidebar.cannotArchiveRunning") : undefined,
      onSelect: (event) => run(entry.id, event),
    };
  });
}

/** Whether "Copy to another project…" has a project to list; without one the folder picker opens at once. */
export function hasOtherProject(own: SidebarProject, projects: readonly SidebarProject[]): boolean {
  return projects.some((project) => project.key !== own.key);
}

/**
 * What a session row's "Copy to another project…" turns its menu into: the
 * sidebar's projects in its order, the session's own checked and disabled,
 * then the folder picker for a folder that is not one of them.
 */
export function copyTargetMenuItems(
  own: SidebarProject,
  projects: readonly SidebarProject[],
  actions: { copyTo(project: SidebarProject): void; pickFolder(): void },
  t: Translate,
): SidebarMenuEntry[] {
  return [
    ...projects.map((project): SidebarMenuEntry => ({
      type: "item",
      id: `project:${project.key}`,
      label: project.name,
      icon: "folder",
      title: project.root,
      checked: project.key === own.key,
      disabled: project.key === own.key,
      onSelect: () => actions.copyTo(project),
    })),
    { type: "separator", id: "separator" },
    { type: "item", id: "other-folder", label: t("sidebar.otherFolder"), icon: "folder-open", onSelect: () => actions.pickFolder() },
  ];
}

export interface GroupMenuInput {
  project: SidebarProject;
  /** Every project as the tree has them now, top to bottom: the moves and the fold items read them. */
  projects: readonly SidebarProject[];
  /** The group expansion the tree shows (the saved choices over the groups kept open). */
  groupExpansion: Readonly<Record<string, boolean>>;
  /** Its families "Archive sessions older than 7 days" would archive. */
  olderCount: number;
  /** Its families "Archive all sessions" would archive: every live one of the project, pinned, running, unread and selected ones aside. */
  allCount: number;
  /** Its families in the archive. */
  archivedCount: number;
  /** Its families "Delete all sessions…" would delete. */
  deletableCount: number;
  /** The OS file manager item's label; null where the server cannot open one for this browser. */
  fileManagerLabel: string | null;
}

/** What a group menu's items do, each for the menu's project. */
export interface GroupMenuActions {
  setPinned(pinned: boolean): void;
  rename(): void;
  resetName(): void;
  openInFiles(): void;
  openInNewTab(): void;
  openInFileManager(): void;
  move(anchorKey: string, position: ProjectMovePosition): void;
  /** Every group at once, open where `expanded` says so. */
  setAllExpanded(expanded: (project: SidebarProject) => boolean): void;
  archiveOlder(): void;
  archiveAll(): void;
  viewArchived(): void;
  /** Turns the menu into the delete question (the menu stays open). */
  askDelete(): void;
}

/**
 * A project group's ⋯ menu, in three groups by what they act on: the project
 * itself, its place in the list (Move up/down within its band, disabled at
 * the band's edges; the fold items disabled when the groups already are so),
 * its sessions (Delete all last, in red).
 */
export function groupMenuItems(input: GroupMenuInput, actions: GroupMenuActions, t: Translate): SidebarMenuEntry[] {
  const { project, projects, groupExpansion, olderCount, allCount, archivedCount, deletableCount, fileManagerLabel } = input;
  const up = adjacentProjectMove(projects, project.key, "up");
  const down = adjacentProjectMove(projects, project.key, "down");
  const nameItems = projectNameMenuEntries(project).map((id): SidebarMenuEntry => (id === "rename-project" ? {
    type: "item",
    id,
    label: t("sidebar.renameProject"),
    icon: "pencil",
    onSelect: () => actions.rename(),
  } : {
    type: "item",
    id,
    label: t("sidebar.resetProjectName"),
    icon: "restore",
    onSelect: () => actions.resetName(),
  }));
  return [
    {
      type: "item",
      id: "pin-project",
      label: t(project.pinned ? "sidebar.unpinProject" : "sidebar.pinProject"),
      icon: project.pinned ? "pin-off" : "pin",
      onSelect: () => actions.setPinned(!project.pinned),
    },
    ...nameItems,
    {
      type: "item",
      id: "open-in-files",
      label: t("sidebar.openInFilesTab"),
      icon: "folder",
      onSelect: () => actions.openInFiles(),
    },
    {
      type: "item",
      id: "open-new-tab",
      label: t("sidebar.openInNewTab"),
      icon: "open-new-tab",
      shortcut: "T",
      onSelect: () => actions.openInNewTab(),
    },
    ...(fileManagerLabel === null ? [] : [{
      type: "item" as const,
      id: "open-in-file-manager",
      label: fileManagerLabel,
      icon: "folder-open" as const,
      onSelect: () => actions.openInFileManager(),
    }]),
    { type: "separator", id: "separator-layout" },
    {
      type: "item",
      id: "move-up",
      label: t("sidebar.moveProjectUp"),
      icon: "chevron-up",
      disabled: up === null,
      onSelect: () => { if (up) actions.move(up.anchorKey, up.position); },
    },
    {
      type: "item",
      id: "move-down",
      label: t("sidebar.moveProjectDown"),
      icon: "chevron-down",
      disabled: down === null,
      onSelect: () => { if (down) actions.move(down.anchorKey, down.position); },
    },
    {
      // This project open, every other one closed.
      type: "item",
      id: "collapse-others",
      label: t("sidebar.collapseOtherGroups"),
      icon: "chevron",
      disabled: projects.every((other) => isGroupExpanded(other, groupExpansion) === (other.key === project.key)),
      onSelect: () => actions.setAllExpanded((other) => other.key === project.key),
    },
    {
      type: "item",
      id: "expand-all",
      label: t("sidebar.expandAllGroups"),
      icon: "chevron-down",
      disabled: projects.every((other) => isGroupExpanded(other, groupExpansion)),
      onSelect: () => actions.setAllExpanded(() => true),
    },
    { type: "separator", id: "separator-sessions" },
    {
      type: "item",
      id: "archive-older",
      label: t("sidebar.archiveOlderThanWeek", { count: olderCount }),
      icon: "archive",
      disabled: olderCount === 0,
      onSelect: () => actions.archiveOlder(),
    },
    {
      // The project's last sessions: archiving them all is what takes its group
      // out of the list (an unpinned group without live sessions is not shown).
      type: "item",
      id: "archive-all",
      label: t("sidebar.archiveAllSessions", { count: allCount }),
      icon: "archive",
      disabled: allCount === 0,
      onSelect: () => actions.archiveAll(),
    },
    {
      type: "item",
      id: "view-archived",
      label: t("sidebar.viewArchived", { count: archivedCount }),
      icon: "archive",
      disabled: archivedCount === 0,
      onSelect: () => actions.viewArchived(),
    },
    {
      type: "item",
      id: "delete-all",
      label: t("sidebar.deleteProjectSessions", { count: deletableCount }),
      icon: "trash",
      danger: true,
      disabled: deletableCount === 0,
      onSelect: ({ keepOpen }) => {
        keepOpen();
        actions.askDelete();
      },
    },
  ];
}

/** An archive project header's ⋯: Restore all, Delete all… (`count` archived families). */
export function archiveGroupMenuItems(
  count: number,
  actions: { restoreAll(): void; askDelete(): void },
  t: Translate,
): SidebarMenuEntry[] {
  return [
    {
      type: "item",
      id: "restore-all",
      label: t("sidebar.restoreAllArchived", { count }),
      icon: "restore",
      disabled: count === 0,
      onSelect: () => actions.restoreAll(),
    },
    { type: "separator", id: "separator-delete" },
    {
      type: "item",
      id: "delete-all",
      label: t("sidebar.deleteAllArchived", { count }),
      icon: "trash",
      danger: true,
      disabled: count === 0,
      onSelect: ({ keepOpen }) => {
        keepOpen();
        actions.askDelete();
      },
    },
  ];
}

export interface ArchiveMenuInput {
  /** The archive's projects, and how many of them are folded. */
  groupCount: number;
  foldedCount: number;
  /** Archived families, and those archived over 30 days ago. */
  allCount: number;
  oldCount: number;
}

/** The archive bar's ⋯: fold or unfold every project, Restore all, the two deletes. */
export function archiveMenuItems(
  input: ArchiveMenuInput,
  actions: { setAllExpanded(expanded: boolean): void; restoreAll(): void; askDelete(scope: ArchiveDeleteScope): void },
  t: Translate,
): SidebarMenuEntry[] {
  const { groupCount, foldedCount, allCount, oldCount } = input;
  return [
    {
      type: "item",
      id: "collapse-all",
      label: t("sidebar.collapseAllGroups"),
      icon: "chevron",
      disabled: foldedCount === groupCount,
      onSelect: () => actions.setAllExpanded(false),
    },
    {
      type: "item",
      id: "expand-all",
      label: t("sidebar.expandAllGroups"),
      icon: "chevron-down",
      disabled: foldedCount === 0,
      onSelect: () => actions.setAllExpanded(true),
    },
    { type: "separator", id: "separator-sessions" },
    {
      type: "item",
      id: "restore-all",
      label: t("sidebar.restoreAllArchived", { count: allCount }),
      icon: "restore",
      disabled: allCount === 0,
      onSelect: () => actions.restoreAll(),
    },
    {
      type: "item",
      id: "delete-old",
      label: t("sidebar.deleteOldArchived", { count: oldCount }),
      icon: "trash",
      danger: true,
      disabled: oldCount === 0,
      onSelect: ({ keepOpen }) => {
        keepOpen();
        actions.askDelete("old");
      },
    },
    {
      type: "item",
      id: "delete-all",
      label: t("sidebar.deleteAllArchived", { count: allCount }),
      icon: "trash",
      danger: true,
      disabled: allCount === 0,
      onSelect: ({ keepOpen }) => {
        keepOpen();
        actions.askDelete("all");
      },
    },
  ];
}

/** The files' Upload key: files, or a folder with its subfolders. */
export function uploadMenuItems(pick: (kind: "files" | "folder") => void, t: Translate): SidebarMenuEntry[] {
  return [
    { type: "item", id: "upload-files", label: t("sidebar.uploadFiles"), icon: "file", onSelect: () => pick("files") },
    { type: "item", id: "upload-folder", label: t("sidebar.uploadFolder"), icon: "folder", onSelect: () => pick("folder") },
  ];
}

/** What a menu's delete question says; `count` is what Delete would delete now. */
export interface DeleteQuestion {
  heading: string;
  /** The heading's tooltip: the project's path. */
  headingTitle?: string;
  notes: string[];
  count: number;
}

/**
 * A project's "Delete all sessions…": what goes, and how many families are
 * kept because they run or wait for input (`deletable`, familiesToDelete()).
 * Someone who only wants the project off the list is sent to Archive all
 * sessions, where that does it: a pinned project stays listed, and
 * `archivable` is 0 when that item has nothing to archive.
 */
export function projectDeleteQuestion(
  project: Pick<SidebarProject, "name" | "root" | "pinned">,
  deletable: { ids: readonly string[]; running: number },
  archivable: number,
  t: Translate,
): DeleteQuestion {
  return {
    heading: t("sidebar.deleteProjectSessionsHeading", { name: project.name }),
    headingTitle: project.root,
    notes: [
      t("sidebar.deleteProjectSessionsMessage"),
      ...(deletable.running > 0 ? [t("sidebar.deleteProjectSessionsRunning", { count: deletable.running })] : []),
      ...(!project.pinned && archivable > 0 ? [t("sidebar.deleteProjectSessionsArchiveHint")] : []),
    ],
    count: deletable.ids.length,
  };
}

/**
 * The archive's deletes: a project header's Delete all… (`project`), or the
 * bar's two (`scope`); `count` archived families. An archived family never
 * runs, so nothing is kept back.
 */
export function archiveDeleteQuestion(
  scope: ArchiveDeleteScope | { projectKey: string },
  project: Pick<SidebarProject, "name" | "root"> | null,
  count: number,
  t: Translate,
): DeleteQuestion {
  return {
    heading: project
      ? t("sidebar.deleteArchivedInProjectHeading", { name: project.name })
      : t(scope === "old" ? "sidebar.deleteOldArchivedHeading" : "sidebar.deleteAllArchivedHeading"),
    headingTitle: project?.root,
    notes: [t("sidebar.deleteArchivedMessage")],
    count,
  };
}
