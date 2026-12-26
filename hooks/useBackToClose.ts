"use client";

import { useEffect, useRef, useState } from "react";
import { pageBackEntries } from "@/lib/back-entries";

// Not in TypeScript's DOM library yet.
interface CloseWatcherLike extends EventTarget {
  destroy(): void;
}
type CloseWatcherConstructor = new () => CloseWatcherLike;

/**
 * While `active`, a touch device's Back (Android's button or gesture) calls
 * `onClose` instead of leaving the page. In Chrome a CloseWatcher takes the
 * request before it reaches the history; other Android browsers get a history
 * entry to go back over (lib/back-entries.ts). Either way the address, which
 * changes when the session does, stays the current one. A browser with neither
 * keeps its own Back. Touch only: on a desktop the close request is Escape,
 * which has its own handlers. Of several, the one that opened last closes
 * first, so an `onClose` that changes must not renew the hold. A hold is spent
 * by one Back: while `active` stays on after it (Settings went up a level, or
 * kept its unsaved edits), the next one takes its place.
 */
export function useBackToClose(active: boolean, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [spent, setSpent] = useState(0);
  useEffect(() => {
    if (!active || !window.matchMedia?.("(pointer: coarse)").matches) return;
    const close = () => {
      setSpent((count) => count + 1);
      onCloseRef.current();
    };
    const entries = pageBackEntries();
    if (entries) return entries.hold(close);
    const CloseWatcher = (window as { CloseWatcher?: CloseWatcherConstructor }).CloseWatcher;
    if (!CloseWatcher) return;
    const watcher = new CloseWatcher();
    watcher.addEventListener("close", close);
    return () => watcher.destroy();
  }, [active, spent]);
}
