"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type PointerEvent,
} from "react";
import { clampPanelWidth } from "@/lib/panel-layout";

interface DragState {
  pointerId: number;
  startPosition: number;
  startWidth: number;
  target: HTMLDivElement;
  previousCursor: string;
  previousUserSelect: string;
}

interface UseResizablePanelOptions {
  ariaLabel: string;
  axis?: "horizontal" | "vertical";
  cssVariable: `--${string}`;
  defaultWidth: number;
  getDefaultWidth?: () => number;
  getMaxWidth: () => number;
  growthDirection: "left" | "right" | "up" | "down";
  maxWidth: number;
  minWidth: number;
  /**
   * False keeps the size the user chose (the stored one, or the last a drag, a
   * key or a reset committed) apart from the one shown: a window too small for
   * it shows less without saving that, and the panel grows back with the window.
   */
  persistClamp?: boolean;
  storageKey: string;
  widthRef: MutableRefObject<number>;
}

type PanelStorage = "sessionStorage" | "localStorage";

function readStoredWidth(store: PanelStorage, storageKey: string): number | null {
  try {
    const stored = window[store].getItem(storageKey);
    if (stored === null) return null;
    const parsed = Number.parseInt(stored, 10);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredWidth(store: PanelStorage, storageKey: string, width: number): void {
  try {
    window[store].setItem(storageKey, String(width));
  } catch {
    // Resizing remains available when storage is unavailable.
  }
}

export function useResizablePanel(options: UseResizablePanelOptions) {
  const {
    ariaLabel,
    axis = "horizontal",
    cssVariable,
    defaultWidth,
    getDefaultWidth,
    getMaxWidth,
    growthDirection,
    maxWidth,
    minWidth,
    persistClamp = true,
    storageKey,
    widthRef,
  } = options;
  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const restoredRef = useRef(false);
  // With persistClamp off: the user's size, which only their own commits change.
  const preferredRef = useRef(defaultWidth);
  const [isResizing, setIsResizing] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  const effectiveMaxWidth = useCallback(
    () => Math.min(maxWidth, Math.max(minWidth, getMaxWidth())),
    [getMaxWidth, maxWidth, minWidth],
  );

  const clampWidth = useCallback(
    (candidate: number) => clampPanelWidth(candidate, minWidth, effectiveMaxWidth()),
    [effectiveMaxWidth, minWidth],
  );

  // The size this tab was left at, or the browser's last choice, or the default.
  const storedWidth = useCallback(
    () => readStoredWidth("sessionStorage", storageKey)
      ?? readStoredWidth("localStorage", storageKey)
      ?? getDefaultWidth?.()
      ?? defaultWidth,
    [defaultWidth, getDefaultWidth, storageKey],
  );
  // From the first render: one that started at the default and was corrected
  // by the effect below slid to its size on every load (the width transitions).
  const [width, setWidth] = useState(() => typeof window === "undefined" ? defaultWidth : clampWidth(storedWidth()));

  const applyLiveWidth = useCallback((nextWidth: number) => {
    widthRef.current = nextWidth;
    panelRef.current?.style.setProperty(cssVariable, `${nextWidth}px`);
  }, [cssVariable, widthRef]);

  const commitWidth = useCallback((candidate: number, source: "restore" | "fit" | "user") => {
    const nextWidth = clampWidth(candidate);
    const changed = nextWidth !== widthRef.current;
    applyLiveWidth(nextWidth);
    setWidth(nextWidth);
    if (source === "fit" && (!persistClamp || !changed)) return;

    // Remember even the initial size: an untouched tab must not pick up another
    // tab's resize on reload. Only a user action sets the default for fresh tabs.
    preferredRef.current = persistClamp ? nextWidth : clampPanelWidth(candidate, minWidth, maxWidth);
    writeStoredWidth("sessionStorage", storageKey, preferredRef.current);
    if (source === "user") writeStoredWidth("localStorage", storageKey, preferredRef.current);
  }, [applyLiveWidth, clampWidth, maxWidth, minWidth, persistClamp, storageKey, widthRef]);

  // Fits the panel to the window again: as it is now, or the user's size
  // (a drag under way keeps the size under the pointer).
  const fitWidth = useCallback(() => {
    commitWidth(persistClamp || dragRef.current ? widthRef.current : preferredRef.current, "fit");
  }, [commitWidth, persistClamp, widthRef]);

  const restoreBodyState = useCallback((drag: DragState) => {
    document.body.style.cursor = drag.previousCursor;
    document.body.style.userSelect = drag.previousUserSelect;
  }, []);

  const finishResize = useCallback((pointerId: number) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== pointerId) return;
    dragRef.current = null;
    restoreBodyState(drag);
    setIsResizing(false);
    // A plain click must not publish this tab's size as a new default.
    commitWidth(widthRef.current, widthRef.current !== drag.startWidth ? "user" : "fit");

    try {
      if (drag.target.hasPointerCapture(pointerId)) {
        drag.target.releasePointerCapture(pointerId);
      }
    } catch {
      // The browser may have already released capture after pointer cancellation.
    }
  }, [commitWidth, restoreBodyState, widthRef]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const activeDrag = dragRef.current;
    if (activeDrag) finishResize(activeDrag.pointerId);

    const target = event.currentTarget;
    target.focus({ preventScroll: true });
    target.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startPosition: axis === "vertical" ? event.clientY : event.clientX,
      startWidth: widthRef.current,
      target,
      previousCursor: document.body.style.cursor,
      previousUserSelect: document.body.style.userSelect,
    };
    document.body.style.cursor = axis === "vertical" ? "row-resize" : "col-resize";
    document.body.style.userSelect = "none";
    setIsResizing(true);
  }, [axis, finishResize, widthRef]);

  const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.pointerType === "mouse" && event.buttons === 0) {
      finishResize(event.pointerId);
      return;
    }
    event.preventDefault();

    const direction = growthDirection === "right" || growthDirection === "down" ? 1 : -1;
    const position = axis === "vertical" ? event.clientY : event.clientX;
    const nextWidth = clampWidth(drag.startWidth + ((position - drag.startPosition) * direction));
    applyLiveWidth(nextWidth);
    event.currentTarget.setAttribute("aria-valuenow", String(nextWidth));
    event.currentTarget.setAttribute("aria-valuetext", `${nextWidth} px`);
  }, [applyLiveWidth, axis, clampWidth, finishResize, growthDirection]);

  const onPointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    finishResize(event.pointerId);
  }, [finishResize]);

  const onPointerCancel = useCallback((event: PointerEvent<HTMLDivElement>) => {
    finishResize(event.pointerId);
  }, [finishResize]);

  const onLostPointerCapture = useCallback((event: PointerEvent<HTMLDivElement>) => {
    finishResize(event.pointerId);
  }, [finishResize]);

  const resetWidth = useCallback(() => {
    const nextDefault = getDefaultWidth?.() ?? defaultWidth;
    commitWidth(nextDefault, "user");
  }, [commitWidth, defaultWidth, getDefaultWidth]);

  const reclampWidth = fitWidth;

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 12;
    const positiveDirection = growthDirection === "right" || growthDirection === "down";
    const positiveKey = axis === "vertical" ? "ArrowDown" : "ArrowRight";
    const negativeKey = axis === "vertical" ? "ArrowUp" : "ArrowLeft";
    const growKey = positiveDirection ? positiveKey : negativeKey;
    const shrinkKey = positiveDirection ? negativeKey : positiveKey;
    // Growing never lowers the user's size: while the window caps the panel
    // below it, grow and End start from that size, not the one shown.
    const growFrom = persistClamp ? widthRef.current : Math.max(widthRef.current, preferredRef.current);

    if (event.key === growKey) {
      event.preventDefault();
      commitWidth(growFrom + step, "user");
    } else if (event.key === shrinkKey) {
      event.preventDefault();
      commitWidth(widthRef.current - step, "user");
    } else if (event.key === "Home") {
      event.preventDefault();
      commitWidth(minWidth, "user");
    } else if (event.key === "End") {
      event.preventDefault();
      commitWidth(Math.max(growFrom, effectiveMaxWidth()), "user");
    } else if (event.key === "Enter") {
      event.preventDefault();
      resetWidth();
    }
  }, [axis, commitWidth, effectiveMaxWidth, growthDirection, minWidth, persistClamp, resetWidth, widthRef]);

  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    commitWidth(storedWidth(), "restore");
  }, [commitWidth, storedWidth]);

  useEffect(() => {
    if (!restoredRef.current) return;
    fitWidth();

    const onResize = () => {
      fitWidth();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [fitWidth]);

  useEffect(() => {
    if (!isResizing) return;
    const cancelResize = () => {
      const drag = dragRef.current;
      if (drag) finishResize(drag.pointerId);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") cancelResize();
    };
    window.addEventListener("blur", cancelResize);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("blur", cancelResize);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [finishResize, isResizing]);

  useEffect(() => {
    return () => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      restoreBodyState(drag);
    };
  }, [restoreBodyState]);

  return {
    isResizing,
    panelRef,
    reclampWidth,
    resetWidth,
    separatorProps: {
      "aria-label": ariaLabel,
      "aria-orientation": axis === "vertical" ? "horizontal" as const : "vertical" as const,
      "aria-valuemax": mounted ? effectiveMaxWidth() : maxWidth,
      "aria-valuemin": minWidth,
      "aria-valuenow": width,
      "aria-valuetext": `${width} px`,
      onDoubleClick: resetWidth,
      onKeyDown,
      onLostPointerCapture,
      onPointerCancel,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      role: "separator" as const,
      tabIndex: 0,
    },
    width,
  };
}
