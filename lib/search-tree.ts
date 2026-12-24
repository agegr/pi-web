export interface SearchTreeNode {
  name: string;
  /** Full relative path of this node, e.g. "components/App.tsx" or "components". */
  path: string;
  isDir: boolean;
  children: SearchTreeNode[];
}

// Numeric and case-blind, as the app's other lists: step2 before step10.
const FILE_NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * The order of names in a file listing. Names the collator holds equal
 * (README and readme, 01 and 1) fall back to their code units, so they keep
 * one order wherever they are listed.
 */
export function compareFileNames(a: string, b: string): number {
  return FILE_NAME_COLLATOR.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Fold flat search-result paths into a directory tree. Directories come
 * before files and siblings are sorted by name at every level, so the
 * results read like the real file tree. Duplicate paths collapse into a
 * single node.
 */
export function buildSearchTree(paths: string[]): SearchTreeNode[] {
  const roots: SearchTreeNode[] = [];
  const byPath = new Map<string, SearchTreeNode>();
  for (const relative of paths) {
    const segments = relative.split("/");
    let current = roots;
    let currentPath = "";
    for (let i = 0; i < segments.length; i++) {
      currentPath = currentPath ? `${currentPath}/${segments[i]}` : segments[i];
      let node = byPath.get(currentPath);
      if (!node) {
        node = { name: segments[i], path: currentPath, isDir: i < segments.length - 1, children: [] };
        byPath.set(currentPath, node);
        current.push(node);
      }
      current = node.children;
    }
  }
  const sort = (nodes: SearchTreeNode[]) => {
    nodes.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : compareFileNames(a.name, b.name)));
    nodes.forEach((n) => sort(n.children));
  };
  sort(roots);
  return roots;
}

/**
 * The topmost file a reader sees in a folded tree: folders come first, so it
 * may sit below them, and a closed folder hides what it holds.
 */
export function firstShownFile<T extends { isDir: boolean; children?: T[] }>(
  nodes: T[],
  isOpen: (folder: T) => boolean,
): T | null {
  for (const node of nodes) {
    if (!node.isDir) return node;
    if (!isOpen(node)) continue;
    const file = firstShownFile(node.children ?? [], isOpen);
    if (file) return file;
  }
  return null;
}
