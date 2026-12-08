"use client";

import { useEffect, type Dispatch, type SetStateAction } from "react";
import { withoutReadMarks } from "@/lib/unread-markers";

/**
 * Drops this browser's unread markers that the shared reads cover, each time
 * the reads change (#1559, lib/unread-markers.ts). A marker that comes in
 * already covered is hidden by `unreadIdsOf()` until the next read drops it.
 *
 * Keyed on the reads alone, never on the markers it writes. React may apply
 * this update again over an older state: while a lower-priority update to
 * the markers waits (the page's first commit runs at Idle priority, and its
 * effects queue their updates there), every render replays the queue from
 * before it, so this update removes the covered marker again and yields a new
 * Map each time. An effect keyed on the markers answered each of those with
 * another update, and the page never left that loop (2026-12-09).
 */
export function useDropReadMarks(
  setMarks: Dispatch<SetStateAction<Map<string, number>>>,
  readAt: Readonly<Record<string, number>> | undefined,
): void {
  useEffect(() => {
    setMarks((prev) => withoutReadMarks(prev, readAt));
  }, [readAt, setMarks]);
}
