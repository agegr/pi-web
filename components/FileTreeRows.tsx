"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { scrollParent } from "@/lib/scroll-parent";

const GROUP_ROWS = 100;
/** Up to this many rows a folder renders them all, so the browser's find reaches them. */
const MAX_PLAIN_ROWS = 300;
const RENDER_MARGIN_PX = 800;

interface Props<Node> {
  nodes: readonly Node[];
  renderRow: (node: Node) => ReactNode;
  /** A row that must stay: an open folder (more than one row high), or one being renamed, dragged or shown a menu. */
  isPinned: (node: Node) => boolean;
}

/**
 * The entries of one folder. A large folder's are rendered in groups, and a
 * group far off screen is an empty box of its rows' height: 5,000 files took
 * seconds to open, and each key typed in the composer 0.1 s while they stayed.
 */
export function FileTreeRows<Node>({ nodes, renderRow, isPinned }: Props<Node>) {
  if (nodes.length <= MAX_PLAIN_ROWS) return nodes.map(renderRow);
  const groups: ReactNode[] = [];
  for (let start = 0; start < nodes.length; start += GROUP_ROWS) {
    const group = nodes.slice(start, start + GROUP_ROWS);
    groups.push(
      <RowGroup key={start} count={group.length} first={start === 0} pinned={group.some(isPinned)}>
        {() => group.map(renderRow)}
      </RowGroup>,
    );
  }
  return groups;
}

function RowGroup({ count, first, pinned, children }: {
  count: number;
  first: boolean;
  pinned: boolean;
  children: () => ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(first);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries[entries.length - 1].isIntersecting),
      { root: scrollParent(element), rootMargin: `${RENDER_MARGIN_PX}px 0px` },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const rendered = near || pinned;
  return (
    <div ref={ref} style={rendered ? undefined : { height: `calc(${count} * var(--row-height-compact))` }}>
      {rendered && children()}
    </div>
  );
}
