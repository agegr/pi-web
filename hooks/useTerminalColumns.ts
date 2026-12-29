"use client";

import { useLayoutEffect, useState } from "react";

/**
 * How many terminal cells the element's content box could hold at its own font, kept up to
 * date as the boxes resize; `null` until measured. A custom UI's panel reports it so the
 * component renders to the width the page shows, as pi's TUI renders to its terminal's.
 *
 * The panel is as wide as its lines (`max-content`) up to `bounds`, so its own width follows
 * what the component last drew: counting the room it may still grow into within `bounds` keeps
 * the measure on the page's width alone. Measured from the current box, word-wrapped lines one
 * cell short of the width narrow the panel, then the next render, and so on, and a panel
 * narrowed once never widens again.
 */
export function useTerminalColumns(node: HTMLElement | null, bounds: HTMLElement | null): number | null {
  const [columns, setColumns] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!node || !bounds || typeof ResizeObserver === "undefined") return;
    let panel: HTMLElement = node;
    while (panel.parentElement && panel.parentElement !== bounds) panel = panel.parentElement;
    const measure = document.createElement("canvas").getContext("2d");
    const fit = () => {
      const style = getComputedStyle(node);
      const boundsStyle = getComputedStyle(bounds);
      const room = bounds.getBoundingClientRect().width
        - parseFloat(boundsStyle.paddingLeft) - parseFloat(boundsStyle.paddingRight)
        - panel.getBoundingClientRect().width;
      const scrollbar = node.offsetWidth - node.clientWidth
        - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
      const available = node.getBoundingClientRect().width - scrollbar
        - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)
        + Math.max(0, room);
      if (!measure || available <= 0) return;
      measure.font = `${style.fontSize} ${style.fontFamily}`;
      const cell = measure.measureText("0").width;
      if (cell > 0) setColumns(Math.floor(available / cell));
    };
    fit();
    // A web font that loads later draws wider or narrower cells than the fallback measured.
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    observer.observe(bounds);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [node, bounds]);
  return columns;
}

/**
 * How many terminal rows the element's content box holds at its own line height, kept up to date as
 * it resizes; `null` until measured. A fullscreen custom UI's panel reports it so the component
 * draws as many rows as the page shows, as pi's TUI draws as many as its terminal has. The element
 * must be as tall as the page gives it, never as tall as its lines: its own height would feed each
 * render into the next.
 */
export function useTerminalRows(node: HTMLElement | null): number | null {
  const [rows, setRows] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const style = getComputedStyle(node);
      // `normal` is the only line height that is no length.
      const fontSize = parseFloat(style.fontSize);
      const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.2;
      const height = node.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (lineHeight > 0 && height > 0) setRows(Math.floor(height / lineHeight));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return rows;
}
