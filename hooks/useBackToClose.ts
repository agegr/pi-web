"use client";

import { useEffect } from "react";

// Not in TypeScript's DOM library yet.
interface CloseWatcherLike extends EventTarget {
  destroy(): void;
}
type CloseWatcherConstructor = new () => CloseWatcherLike;

/**
 * While `active`, a touch device's Back (Android's button or gesture) calls
 * `onClose` instead of leaving the page. CloseWatcher takes the request before
 * it reaches the history, so nothing is pushed there and the address, which
 * changes when the session does, stays the current one. A browser without it
 * keeps its own Back. Touch only: on a desktop the close request is Escape,
 * which has its own handlers. `onClose` must be stable.
 */
export function useBackToClose(active: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!active || !window.matchMedia?.("(pointer: coarse)").matches) return;
    const CloseWatcher = (window as { CloseWatcher?: CloseWatcherConstructor }).CloseWatcher;
    if (!CloseWatcher) return;
    const watcher = new CloseWatcher();
    watcher.addEventListener("close", onClose);
    return () => watcher.destroy();
  }, [active, onClose]);
}
