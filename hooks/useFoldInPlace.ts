"use client";

import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { scrollParent } from "@/lib/scroll-parent";

/**
 * Keeps the control of a long block where it was clicked when the block folds.
 *
 * Open, such a control sticks to the top of the transcript, so the block folds from
 * wherever the reading is (#2113, #2248). Folding drops the text above the reading
 * position; the control is put back where it stood on screen, with what follows the
 * block under it, instead of leaving the scroll offset to land in whatever now sits there.
 *
 * Call `holdPlace()` in the click that folds; `ref` goes on the control.
 */
export function useFoldInPlace<T extends HTMLElement>(expanded: boolean): { ref: RefObject<T | null>; holdPlace: () => void } {
  const ref = useRef<T>(null);
  const fromTopRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const fromTop = fromTopRef.current;
    fromTopRef.current = null;
    const control = ref.current;
    if (fromTop === null || !control) return;
    const container = scrollParent(control);
    if (container) container.scrollTop += control.getBoundingClientRect().top - fromTop;
  }, [expanded]);
  const holdPlace = useCallback(() => {
    fromTopRef.current = ref.current?.getBoundingClientRect().top ?? null;
  }, []);
  return { ref, holdPlace };
}
