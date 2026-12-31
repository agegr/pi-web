"use client";

import { useEffect, useMemo, useState, type CSSProperties, type RefObject } from "react";
import { columnOffsets, measureColumnWidths, parseDelimitedTable, visibleColumnRange, visibleRowRange } from "@/lib/delimited-table";

const ROW_HEIGHT = 26;
const GUTTER_WIDTH = 56;
const OVERSCAN_ROWS = 20;
const OVERSCAN_COLUMNS = 3;

function tableRange(rowCount: number, offsets: number[], element?: HTMLElement) {
  const rows = visibleRowRange(rowCount, ROW_HEIGHT, (element?.scrollTop ?? 0) - ROW_HEIGHT,
    element?.clientHeight ?? 0, OVERSCAN_ROWS);
  // The sticky gutter takes space in both the viewport and the underlying row.
  const width = element?.clientWidth ? Math.max(1, element.clientWidth - GUTTER_WIDTH) : 0;
  const columns = visibleColumnRange(offsets, element?.scrollLeft ?? 0, width, OVERSCAN_COLUMNS);
  return { start: rows.start, end: rows.end, first: columns.start, last: columns.end };
}

const ROW: CSSProperties = {
  display: "flex",
  height: ROW_HEIGHT,
  boxSizing: "border-box",
  borderBottom: "1px solid var(--border)",
};

// The source view's line-number gutter, kept beside the columns while they
// scroll sideways. Opaque (--bg-panel), or cells would show through it.
const GUTTER: CSSProperties = {
  position: "sticky",
  left: 0,
  zIndex: 1,
  boxSizing: "border-box",
  width: GUTTER_WIDTH,
  flexShrink: 0,
  padding: "0 10px",
  display: "flex",
  alignItems: "center",
  justifyContent: "flex-end",
  color: "var(--text-dim)",
  background: "var(--bg-panel)",
  borderRight: "1px solid var(--border)",
  fontSize: 11,
  fontVariantNumeric: "tabular-nums",
  userSelect: "none",
};

const CELL: CSSProperties = {
  boxSizing: "border-box",
  flexShrink: 0,
  padding: "0 10px",
  lineHeight: `${ROW_HEIGHT - 1}px`,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  borderRight: "1px solid var(--border)",
};

/**
 * A `.csv` / `.tsv` file as a table: the first record is a sticky header, the
 * gutter shows the file line each record starts on. Rows have one fixed
 * height and only those around the viewport are rendered, so a large file
 * scrolls without a DOM per row. The viewer's own content box scrolls (its
 * position is saved and restored like the source view's); `scrollRef` is it.
 * `complete: false` means `content` is a loaded prefix of the file, whose cut
 * last record is left out.
 */
export function DelimitedTable({
  content,
  filePath,
  complete,
  scrollRef,
}: {
  content: string;
  filePath: string;
  complete: boolean;
  scrollRef: RefObject<HTMLElement | null>;
}) {
  const table = useMemo(() => parseDelimitedTable(content, filePath, complete), [complete, content, filePath]);
  const widths = useMemo(() => measureColumnWidths(table.columns, table.rows), [table]);
  const offsets = useMemo(() => columnOffsets(widths), [widths]);
  const totalWidth = GUTTER_WIDTH + offsets[widths.length];
  const rowCount = table.rows.length;
  const [range, setRange] = useState(() => tableRange(rowCount, offsets));

  // A passive effect: the scroll box's ref is attached only after this
  // component's layout effects have run.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let frame: number | null = null;
    let previous: ReturnType<typeof tableRange> | undefined;
    const sync = () => {
      const next = tableRange(rowCount, offsets, element);
      if (previous && previous.start === next.start && previous.end === next.end &&
          previous.first === next.first && previous.last === next.last) return;
      previous = next;
      setRange(next);
    };
    const handleScroll = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        sync();
      });
    };
    sync();
    element.addEventListener("scroll", handleScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", handleScroll);
      observer?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [scrollRef, rowCount, offsets]);

  if (table.columns.length === 0) return null;

  // A refreshed file may shrink before the passive effect measures it again.
  const { start, end, first, last } = range;
  const visibleWidths = widths.slice(first, last);
  const cells = (values: string[], role: "columnheader" | "cell") => visibleWidths.map((width, index) => {
    const column = first + index;
    const value = values[column] ?? "";
    return (
      <div key={column} role={role} aria-colindex={column + 2} title={value || undefined}
        style={{ ...CELL, width, marginLeft: index === 0 ? offsets[first] : 0 }}>
        {value}
      </div>
    );
  });
  const rows = [];
  for (let index = start; index < Math.min(end, rowCount); index += 1) {
    const row = table.rows[index];
    rows.push(
      <div
        key={index}
        role="row"
        aria-rowindex={index + 2}
        style={{ ...ROW, position: "absolute", top: index * ROW_HEIGHT, left: 0, width: totalWidth }}
      >
        <div role="rowheader" aria-colindex={1} style={GUTTER}>{table.rowLines[index]}</div>
        {cells(row, "cell")}
      </div>,
    );
  }

  return (
    <div
      role="table"
      aria-rowcount={table.rows.length + 1}
      aria-colcount={table.columns.length + 1}
      style={{
        width: totalWidth,
        minWidth: "100%",
        fontFamily: "var(--font-mono)",
        fontWeight: "var(--font-mono-weight)",
        fontSize: 12,
        color: "var(--text-muted)",
        background: "var(--bg)",
      }}
    >
      <div
        role="row"
        aria-rowindex={1}
        style={{
          ...ROW,
          position: "sticky",
          top: 0,
          zIndex: 2,
          width: totalWidth,
          background: "var(--bg-panel)",
          color: "var(--text)",
          fontWeight: 600,
        }}
      >
        <div role="rowheader" aria-colindex={1} style={GUTTER}>{table.headerLine}</div>
        {cells(table.columns, "columnheader")}
      </div>
      <div style={{ position: "relative", height: table.rows.length * ROW_HEIGHT }}>
        {rows}
      </div>
    </div>
  );
}
