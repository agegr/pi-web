"use client";

import { useLayoutEffect, useState } from "react";

/**
 * How many terminal cells fit across the element's content box at its own font, kept up to
 * date as the box resizes; `null` until measured. A custom UI's panel reports it so the
 * component renders to the width the page shows, as pi's TUI renders to its terminal's.
 */
export function useTerminalColumns(node: HTMLElement | null): number | null {
  const [columns, setColumns] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = document.createElement("canvas").getContext("2d");
    const fit = () => {
      const style = getComputedStyle(node);
      const available = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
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
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [node]);
  return columns;
}
