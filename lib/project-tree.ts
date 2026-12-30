import type { BranchPreview } from "@/lib/types";
import { withoutMessageSignatures } from "./message-signatures";
import { isRecord } from "./is-record";
import { userMessageLabel } from "./session-reference-block";
import { sliceText } from "./text-cut";

// BranchNavigator still traverses recursively, so keep the response tree shallow.
export const MAX_PROJECTED_TREE_DEPTH = 200;
const MAX_BRANCH_PREVIEW_LENGTH = 40;

type ProjectableEntry = {
  id: string;
  type: string;
  message?: unknown;
};

/** Wire format for `tree=summary`: navigation structure without any body. */
export interface SummaryTreeNode {
  entry: {
    id: string;
    parentId: string | null;
    type: string;
    timestamp: string;
  };
  children: SummaryTreeNode[];
  compressedEntryIds?: string[];
  /** How many entries the node folds, when `compressedEntryIds` keeps only some of them. */
  compressedCount?: number;
  branchPreview?: BranchPreview;
}

/** Loose input shape: accepts the SDK tree as well as the projected tree. */
interface SummaryInputNode {
  entry: { id: string; type: string; parentId?: string | null; timestamp?: string };
  children: SummaryInputNode[];
  compressedEntryIds?: string[];
  branchPreview?: BranchPreview;
}

/**
 * Strip message payloads from a projected tree, keeping only navigation
 * fields: entry id/parent/type/timestamp, children, compressed ids, and the
 * bounded preview. Responses with base64 images, tool outputs, or long
 * thinking blocks never leak through the summary path.
 *
 * `keepEntryId` names the folded ids a reader needs (the branch panel looks
 * up the leaf and the labeled entries in them); the others go, their number
 * kept as `compressedCount`. A linear session's every id went out on every
 * read: 11 bytes an entry, 178 KB at 16.5k entries.
 *
 * Iterative with an explicit stack: a linear session's projected tree can be
 * thousands of levels deep (see MAX_PROJECTED_TREE_DEPTH), and recursion
 * would overflow the call stack exactly like the TUI bug this module guards
 * against elsewhere.
 */
export function toSummaryTree(
  nodes: readonly SummaryInputNode[],
  options: { keepEntryId?: (entryId: string) => boolean } = {},
): SummaryTreeNode[] {
  const summaryRoots: SummaryTreeNode[] = [];
  // Frames pair each input node with the summary node under construction.
  const stack: Array<{ input: SummaryInputNode; into: SummaryTreeNode[] } | { input: SummaryInputNode; summary: SummaryTreeNode }> = [];
  for (let i = nodes.length - 1; i >= 0; i--) stack.push({ input: nodes[i], into: summaryRoots });

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const { input } = frame;
    const compressed = input.compressedEntryIds ?? [];
    const kept = options.keepEntryId ? compressed.filter(options.keepEntryId) : compressed;
    const summary: SummaryTreeNode = {
      entry: {
        id: input.entry.id,
        parentId: input.entry.parentId ?? null,
        type: input.entry.type,
        timestamp: input.entry.timestamp ?? "",
      },
      children: [],
      ...(kept.length ? { compressedEntryIds: kept } : {}),
      ...(kept.length < compressed.length ? { compressedCount: compressed.length } : {}),
      ...(input.branchPreview ? { branchPreview: input.branchPreview } : {}),
    };
    (frame as { into?: SummaryTreeNode[] }).into!.push(summary);
    for (let i = input.children.length - 1; i >= 0; i--) {
      stack.push({ input: input.children[i], into: summary.children });
    }
  }
  return summaryRoots;
}

type ProjectableTreeNode<T> = {
  entry: ProjectableEntry;
  children: T[];
  compressedEntryIds?: string[];
  branchPreview?: BranchPreview;
};

function appendPreviewText(current: string, value: unknown): string {
  if (typeof value !== "string" || current.length > MAX_BRANCH_PREVIEW_LENGTH) return current;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return current;
  const separator = current ? " " : "";
  const prefix = current + separator;
  if (prefix.length >= MAX_BRANCH_PREVIEW_LENGTH + 1) {
    return prefix.slice(0, MAX_BRANCH_PREVIEW_LENGTH + 1);
  }
  const remaining = MAX_BRANCH_PREVIEW_LENGTH + 1 - prefix.length;
  return prefix + normalized.slice(0, remaining);
}

function previewForEntry(entry: ProjectableEntry): BranchPreview | undefined {
  if (entry.type !== "message" || !isRecord(entry.message) || typeof entry.message.role !== "string") {
    return undefined;
  }
  // Transcript system messages (Pi >= 0.86) carry the prompt text, not a turn.
  if (entry.message.role === "system") return undefined;

  const { content, role: messageRole } = entry.message;
  const label = (value: unknown) => (messageRole === "user" && typeof value === "string" ? userMessageLabel(value) : value);
  let text = "";
  let hasImage = false;
  if (typeof content === "string") {
    text = appendPreviewText(text, label(content));
  } else if (Array.isArray(content)) {
    for (const block of content) {
      if (!isRecord(block)) continue;
      if (block.type === "image") hasImage = true;
      if (block.type === "text") text = appendPreviewText(text, label(block.text));
      if (text.length > MAX_BRANCH_PREVIEW_LENGTH) break;
    }
  }

  if (text.length > MAX_BRANCH_PREVIEW_LENGTH) {
    text = `${sliceText(text, 0, MAX_BRANCH_PREVIEW_LENGTH)}…`;
  } else if (!text) {
    text = hasImage
      ? "[image]"
      : entry.message.role === "assistant"
        ? "[assistant]"
        : "message";
  }

  const role = entry.message.role === "user" || entry.message.role === "assistant"
    ? entry.message.role
    : undefined;
  return { ...(role ? { role } : {}), text };
}

/**
 * Project the session tree into the shallow navigation tree sent to the client.
 * Keeps roots, branch points, and leaves while contracting single-child chains
 * without recursive traversal. Contracted entry IDs are attached to the next
 * visible node so the UI can still recognize an active leaf inside the chain.
 */
export function projectTreeForResponse<T extends ProjectableTreeNode<T>>(
  nodes: T[]
): T[] {
  const keep = new Set<T>();
  const roots = new Set(nodes);
  const seen = new Set<T>();
  const stack = [...nodes];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);

    if (
      roots.has(node) ||
      node.children.length !== 1
    ) {
      keep.add(node);
    }

    for (const child of node.children) {
      stack.push(child);
    }
  }

  const cloneNode = (node: T, compressedEntryIds?: string[], branchPreview?: BranchPreview): T => {
    const message = node.entry.type === "message"
      ? withoutMessageSignatures(node.entry.message)
      : node.entry.message;
    return {
      ...node,
      entry: message === node.entry.message ? node.entry : { ...node.entry, message },
      children: [],
      ...(compressedEntryIds?.length ? { compressedEntryIds } : {}),
      ...(branchPreview ? { branchPreview } : {}),
    };
  };
  const projectedRoots = nodes.map((node) => cloneNode(node, undefined, previewForEntry(node.entry)));
  const tasks = nodes.map((source, index) => ({
    source,
    projected: projectedRoots[index],
    depth: 1,
  }));

  const appendFlattenedKeptDescendants = (source: T, projectedParent: T) => {
    const pending = [{
      node: source,
      compressedEntryIds: [] as string[],
      branchPreview: undefined as BranchPreview | undefined,
    }];
    const flattenedSeen = new Set<T>();

    while (pending.length > 0) {
      const { node, compressedEntryIds, branchPreview } = pending.pop()!;
      if (flattenedSeen.has(node)) continue;
      flattenedSeen.add(node);
      const nextPreview = branchPreview ?? previewForEntry(node.entry);

      if (keep.has(node)) {
        projectedParent.children.push(cloneNode(node, compressedEntryIds, nextPreview));
      }

      for (let i = node.children.length - 1; i >= 0; i--) {
        pending.push({
          node: node.children[i],
          compressedEntryIds: keep.has(node)
            ? []
            : [...compressedEntryIds, node.entry.id],
          branchPreview: keep.has(node) ? undefined : nextPreview,
        });
      }
    }
  };

  while (tasks.length > 0) {
    const { source, projected, depth } = tasks.pop()!;

    for (const sourceChild of source.children) {
      let child = sourceChild;

      if (depth >= MAX_PROJECTED_TREE_DEPTH) {
        appendFlattenedKeptDescendants(child, projected);
        continue;
      }

      const compressedEntryIds: string[] = [];
      let branchPreview = previewForEntry(child.entry);
      while (!keep.has(child) && child.children.length === 1) {
        compressedEntryIds.push(child.entry.id);
        child = child.children[0];
        branchPreview ??= previewForEntry(child.entry);
      }

      if (!keep.has(child)) {
        continue;
      }

      const projectedChild = cloneNode(child, compressedEntryIds, branchPreview);
      projected.children.push(projectedChild);
      tasks.push({ source: child, projected: projectedChild, depth: depth + 1 });
    }
  }

  return projectedRoots;
}
