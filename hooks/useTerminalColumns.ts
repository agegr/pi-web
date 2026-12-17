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
