"use client";

import { useState, useMemo, useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { BranchPreview, SessionEntry, SessionTreeNode } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import type { EntryLabels } from "@/lib/entry-labels";
import { EntryLabelIcon } from "./EntryLabel";

interface Props {
  tree: SessionTreeNode[];
  activeLeafId: string | null;
  onLeafChange: (leafId: string | null) => void;
  /** Only the panel, under `containerRef`: the top bar draws its button itself */
  inline?: boolean;
  /** When inline, use this ref's bounding rect to size/position the panel */
  containerRef?: React.RefObject<HTMLElement | null>;
  /** Controlled open state for inline mode */
  open?: boolean;
  /** Whether a session is currently active (used to show appropriate empty reason) */
  hasSession?: boolean;
  /** The session is running: the tree stays readable but branches cannot be switched */
  locked?: boolean;
  /** pi's entry labels: a row shows those of the entries it stands for, as `/tree` shows them */
  labels?: EntryLabels;
}

// Transcript system messages hold the prompt, not a turn, so they never label a branch.
function isMessageEntry(entry: SessionEntry): boolean {
  return entry.type === "message" && "message" in entry && entry.message.role !== "system";
}

// A summary tree keeps only the folded ids the panel reads (the leaf, labeled entries) and counts the rest.
function compressedCount(node: SessionTreeNode): number {
  return node.compressedCount ?? node.compressedEntryIds?.length ?? 0;
}

// Compress a visible linear chain into the first branching/leaf node.
// Server-side compressed IDs also count as skipped nodes.
// branchPreview is the bounded preview of the first message on the source
// chain. labelEntry keeps unprojected/test shapes working as a fallback.
// entryIds are the entries the row stands for, in order, the server's
// compressed ones included (of a summary tree, those it kept).
export function compressChain(node: SessionTreeNode): {
  node: SessionTreeNode;
  skipped: number;
  branchPreview?: BranchPreview;
  labelEntry: SessionEntry;
  entryIds: string[];
} {
  let current = node;
  let branchPreview = current.branchPreview;
  let labelEntry: SessionEntry | null = isMessageEntry(current.entry) ? current.entry : null;
  let skipped = compressedCount(current);
  const entryIds = [...(current.compressedEntryIds ?? []), current.entry.id];
  while (current.children.length === 1) {
    current = current.children[0];
    branchPreview ??= current.branchPreview;
    if (!labelEntry && isMessageEntry(current.entry)) labelEntry = current.entry;
    skipped += 1 + compressedCount(current);
    entryIds.push(...(current.compressedEntryIds ?? []), current.entry.id);
  }
  return { node: current, skipped, branchPreview, labelEntry: labelEntry ?? current.entry, entryIds };
}

/** The entry labels of a row's entries, in their order. */
export function rowEntryLabels(entryIds: readonly string[], labels: EntryLabels | undefined): string[] {
  if (!labels) return [];
  const rowLabels: string[] = [];
  for (const entryId of entryIds) {
    const label = labels[entryId];
    if (label) rowLabels.push(label);
  }
  return rowLabels;
}

// Top-level rows of the panel: with multiple roots (a branch was started from
// the very first message) the roots themselves are the branches; otherwise the
// children of the first branching node.
export function selectTopLevelBranches(tree: SessionTreeNode[]): SessionTreeNode[] {
  if (tree.length > 1) return tree;
  if (tree.length === 0) return [];
  const first = compressChain(tree[0]).node;
  return first.children.length > 1 ? first.children : [];
}

function getLabel(entry: SessionEntry): string {
  if (entry.type === "message" && isMessageEntry(entry)) {
    const msg = entry.message as { role: string; content: unknown };
    const content = msg.content;
    let text = "";
    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      text = content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join(" ");
    }
    // Cut by code points: a cut through an emoji would show half of it.
    const points = Array.from(text);
    if (points.length > 40) text = points.slice(0, 40).join("") + "…";
    if (text) return text;
    if (msg.role === "assistant") return "[assistant]";
  }
  return entry.type;
}

// Does the tree have any branching at all? Iterative: a linear chain has no
// branching but recursing over it would overflow the stack, so walk with a stack.
export function hasSessionBranches(nodes: SessionTreeNode[]): boolean {
  // Sessions branched from the very first message have multiple root nodes.
  if (nodes.length > 1) return true;
  const stack: SessionTreeNode[] = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.children.length > 1) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

// Reserve space for the preview even on a phone. Only the drawing is capped:
// parent/child navigation follows the actual tree at every depth.
const MAX_GUIDES = 6;

export function branchRows(roots: SessionTreeNode[]) {
  type Position = { node: SessionTreeNode; parent: number; isLast: boolean; parentLines: boolean[] };
  const rows: Array<Omit<Position, "node"> & ReturnType<typeof compressChain>> = [];
  const stack: Position[] = [];
  function push(nodes: SessionTreeNode[], parent: number, parentLines: boolean[]) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      stack.push({ node: nodes[i], parent, isLast: i === nodes.length - 1, parentLines });
    }
  }
  push(roots, -1, []);
  while (stack.length) {
    const { node, parent, isLast, parentLines } = stack.pop()!;
    const chain = compressChain(node);
    const index = rows.push({ ...chain, parent, isLast, parentLines }) - 1;
    if (chain.node.children.length) {
      push(chain.node.children, index, [...parentLines, !isLast].slice(-MAX_GUIDES));
    }
  }
  return rows;
}

type BranchRow = ReturnType<typeof branchRows>[number];

export function branchKeyTarget(rows: readonly BranchRow[], index: number, key: string, rtl: boolean): number | null {
  if (!rows[index]) return null;
  switch (key) {
    case "ArrowDown": return Math.min(index + 1, rows.length - 1);
    case "ArrowUp": return Math.max(index - 1, 0);
    case "Home": return 0;
    case "End": return rows.length - 1;
    case "ArrowLeft":
    case "ArrowRight":
      if (key === (rtl ? "ArrowLeft" : "ArrowRight")) return rows[index + 1]?.parent === index ? index + 1 : index;
      return rows[index].parent < 0 ? index : rows[index].parent;
    default: return null;
  }
}

function BranchList({ roots, activeLeafId, onLeafChange, locked, labels }: Pick<Props, "activeLeafId" | "onLeafChange" | "locked" | "labels"> & { roots: SessionTreeNode[] }) {
  const { t } = useI18n();
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => branchRows(roots), [roots]);
  const current = activeLeafId ? rows.findIndex((row) => row.entryIds.includes(activeLeafId)) : -1;
  const path = new Set<number>();
  for (let i = current; i >= 0; i = rows[i].parent) path.add(i);

  // Reveal once on open, not on every streaming update. Do not move focus or
  // scroll the chat behind the panel.
  useLayoutEffect(() => {
    const panel = list.current;
    const selected = panel?.querySelector<HTMLButtonElement>('[aria-current="true"]');
    if (!panel || !selected || selected.disabled) return;
    const bounds = panel.getBoundingClientRect();
    const row = selected.getBoundingClientRect();
    if (row.bottom > bounds.bottom) panel.scrollTop += Math.ceil(row.bottom - bounds.bottom);
  }, []);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (locked || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
      || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
    const rtl = horizontal && getComputedStyle(event.currentTarget).direction === "rtl";
    const next = branchKeyTarget(rows, index, event.key, rtl);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    const target = list.current?.querySelector<HTMLButtonElement>(`[data-branch-row="${next}"]`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }

  return (
    <div ref={list} style={{ padding: "4px 12px 8px", maxHeight: 260, overflowY: "auto" }}>
      {locked && (
        <div style={{ padding: "2px 0 4px", fontSize: 11, color: "var(--text-dim)", fontStyle: "italic" }}>
          {t("i18n.branchesLockedWhileRunning")}
        </div>
      )}
      {rows.map((row, index) => (
        <BranchButton key={row.node.entry.id} row={row} index={index} current={index === current}
          onPath={path.has(index)} labels={labels} onSelect={locked ? undefined : onLeafChange} navigate={navigate} />
      ))}
    </div>
  );
}

interface BranchButtonProps {
  row: BranchRow;
  index: number;
  current: boolean;
  onPath: boolean;
  onSelect?: (id: string) => void;
  navigate: (event: KeyboardEvent<HTMLButtonElement>, index: number) => void;
  labels?: EntryLabels;
}

function BranchButton({ row, index, current, onPath, onSelect, navigate, labels }: BranchButtonProps) {
  const { t } = useI18n();
  const { node: rep, skipped, branchPreview, labelEntry, entryIds, parentLines, isLast } = row;
  const entryLabels = rowEntryLabels(entryIds, labels);
  const label = branchPreview?.text ?? getLabel(labelEntry);
  const role = branchPreview
    ? branchPreview.role ?? null
    : isMessageEntry(labelEntry)
      ? (labelEntry as { message: { role: string } }).message.role
      : null;

  return (
      <button
        type="button"
        data-branch-row={index}
        aria-current={current ? "true" : undefined}
        onKeyDown={(event) => navigate(event, index)}
        className="rounded-sm enabled:hover:bg-bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        disabled={!onSelect}
        style={{
          display: "flex",
          alignItems: "center",
          width: "100%",
          height: 24,
          padding: 0,
          border: "none",
          backgroundColor: current ? "var(--bg-selected)" : undefined,
          font: "inherit",
          textAlign: "start",
          cursor: onSelect ? "pointer" : "default",
        }}
        onClick={onSelect ? () => onSelect(rep.entry.id) : undefined}
      >
        {/* Indent guide lines */}
        {parentLines.map((hasLine, i) => (
          <div key={i} style={{ width: 16, flexShrink: 0, position: "relative", height: "100%", alignSelf: "stretch" }}>
            {hasLine && (
              <div style={{
                position: "absolute",
                insetInlineStart: 7,
                top: 0,
                bottom: 0,
                width: 1,
                background: "var(--border)",
              }} />
            )}
          </div>
        ))}

        {/* Branch connector */}
        <div style={{ width: 16, flexShrink: 0, position: "relative", height: "100%", alignSelf: "stretch" }}>
          {/* vertical line up (to parent) */}
          <div style={{
            position: "absolute",
            insetInlineStart: 7,
            top: 0,
            bottom: isLast ? "50%" : 0,
            width: 1,
            background: "var(--border)",
          }} />
          {/* horizontal line to node */}
          <div style={{
            position: "absolute",
            insetInlineStart: 7,
            top: "50%",
            width: 9,
            height: 1,
            background: "var(--border)",
          }} />
        </div>

        {/* Node dot */}
        <div style={{
          width: 7,
          height: 7,
          borderRadius: "50%",
          flexShrink: 0,
          background: current ? "var(--accent)" : onPath ? "var(--text-muted)" : "var(--border)",
          border: onPath ? "none" : "1px solid var(--text-dim)",
          marginInlineEnd: 6,
          transition: "background 0.12s",
        }} />

        {/* Role badge */}
        {role && (
          <span style={{
            fontSize: 9,
            fontFamily: "var(--font-mono)",
            color: role === "user" ? "var(--accent)" : "var(--text-dim)",
            background: "var(--bg-hover)",
            border: "1px solid var(--border)",
            borderRadius: 3,
            padding: "0 4px",
            marginInlineEnd: 5,
            flexShrink: 0,
            lineHeight: "16px",
          }}>
            {role === "user" ? "U" : "A"}
          </span>
        )}

        {/* Skipped indicator */}
        {skipped > 0 && (
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginInlineEnd: 5, flexShrink: 0 }}>
            +{skipped}
          </span>
        )}

        {/* pi's entry labels, before the text as /tree puts them */}
        {entryLabels.length > 0 && (
          <span
            data-branch-entry-labels=""
            title={entryLabels.map((entryLabel) => t("chat.entryLabel", { label: entryLabel })).join("\n")}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              minWidth: 0,
              maxWidth: "50%",
              marginInlineEnd: 6,
              fontSize: 11,
              color: "var(--accent)",
            }}
          >
            <EntryLabelIcon size={10} />
            <span dir="auto" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {entryLabels.join(" · ")}
            </span>
          </span>
        )}

        {/* Label */}
        <span dir="auto" title={label} style={{
          fontSize: 11,
          color: current ? "var(--text)" : onPath ? "var(--text-muted)" : "var(--text-dim)",
          fontWeight: current ? 500 : 400,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flex: 1,
          minWidth: 0,
        }}>
          {label}
        </span>
      </button>
  );
}

export function BranchNavigator({ tree, activeLeafId, onLeafChange, inline, containerRef, open: openProp, hasSession, locked = false, labels }: Props) {
  const { t } = useI18n();
  const [openInternal, setOpenInternal] = useState(false);
  const open = openProp !== undefined ? openProp : openInternal;
  const [dropdownPos, setDropdownPos] = useState<{ top: number; left: number; width: number } | null>(null);

  useEffect(() => {
    if (!open || !inline) return;
    const anchor = containerRef?.current;
    if (!anchor) return;
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      setDropdownPos({ top: rect.bottom, left: rect.left, width: rect.width });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(anchor);
    return () => ro.disconnect();
  }, [open, inline, containerRef]);

  const topLevel = useMemo(() => hasSession && (open || !inline) ? selectTopLevelBranches(tree) : [], [open, inline, hasSession, tree]);
  const noBranchReason = !hasSession
    ? t("i18n.noActiveSession")
    : !topLevel.length
      ? t("i18n.noBranches")
      : null;

  const hasContent = !noBranchReason && topLevel.length > 0;
  const panel = hasContent ? (
    <BranchList roots={topLevel} activeLeafId={activeLeafId} onLeafChange={onLeafChange} locked={locked} labels={labels} />
  ) : (
    <div style={{ padding: "10px 16px", fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
      {noBranchReason}
    </div>
  );

  const branchIcon = (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: hasContent ? "var(--accent)" : "var(--text-dim)", flexShrink: 0 }}>
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  );

  const chevron = (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ marginLeft: 2, transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
      <polyline points="2 3.5 5 6.5 8 3.5" />
    </svg>
  );


  if (inline) {
    if (!open || !dropdownPos) return null;
    return (
      <div style={{
        position: "fixed",
        top: dropdownPos.top,
        left: dropdownPos.left,
        width: dropdownPos.width,
        background: "var(--bg-panel)",
        borderBottom: "1px solid var(--border)",
        zIndex: 500,
      }}>
        {panel}
      </div>
    );
  }

  return (
    <div style={{ borderBottom: "1px solid var(--border)", background: "var(--bg)", flexShrink: 0, position: "relative" }}>
      {/* Header toggle */}
      <button
        aria-expanded={open}
        onClick={() => setOpenInternal((v) => !v)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          padding: "5px 12px",
          background: "none",
          border: "none",
          cursor: "pointer",
          color: "var(--text-muted)",
          fontSize: 11,
          textAlign: "left",
        }}
      >
        {branchIcon}
         <span style={{ color: "var(--text-muted)" }}>{t("i18n.branches")}</span>
        {chevron}
      </button>

      {/* Tree panel - overlay */}
      {open && (
        <div className="motion-open-down" style={{
          position: "absolute",
          top: "100%",
          left: 0,
          right: 0,
          background: "var(--bg)",
          borderBottom: "1px solid var(--border)",
          boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
          zIndex: 100,
        }}>
          {panel}
        </div>
      )}
    </div>
  );
}
