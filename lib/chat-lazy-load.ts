export const VISIBLE_PAGE_SIZE = 50;
export const CHAT_SCROLL_TAIL_TOLERANCE = 8;
export const CHAT_SCROLL_REATTACH_TOLERANCE = 96;

export function getVisibleRenderWindow(totalCount: number, visibleCount: number): {
  startIndex: number;
  hasMore: boolean;
} {
  const clampedVisibleCount = Math.min(Math.max(visibleCount, 0), Math.max(totalCount, 0));
  const startIndex = Math.max(0, totalCount - clampedVisibleCount);
  return { startIndex, hasMore: startIndex > 0 };
}

export function getNextVisibleCount(currentVisibleCount: number, pageSize = VISIBLE_PAGE_SIZE): number {
  return currentVisibleCount + pageSize;
}

export function captureScrollDistance(scrollHeight: number, scrollTop: number): number {
  return scrollHeight - scrollTop;
}

export function restoreScrollTop(scrollHeight: number, savedDistance: number): number {
  return Math.max(0, scrollHeight - savedDistance);
}

export function isScrollAtTail(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  tolerance = CHAT_SCROLL_TAIL_TOLERANCE,
): boolean {
  return scrollTop + clientHeight >= scrollHeight - tolerance;
}

export function getLiveFollowAttached(
  wasAttached: boolean,
  previousScrollTop: number,
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  reattachTolerance = CHAT_SCROLL_REATTACH_TOLERANCE,
): boolean {
  if (isScrollAtTail(scrollTop, clientHeight, scrollHeight)) return true;
  if (scrollTop < previousScrollTop) return false;
  if (
    !wasAttached
    && scrollTop > previousScrollTop
    && isScrollAtTail(scrollTop, clientHeight, scrollHeight, reattachTolerance)
  ) return true;
  return wasAttached;
}

export function shouldShowScrollToLatest(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  tolerance = CHAT_SCROLL_TAIL_TOLERANCE,
): boolean {
  if (scrollHeight <= clientHeight) return false;
  return !isScrollAtTail(scrollTop, clientHeight, scrollHeight, tolerance);
}

export function getPromptAnchorSpacerHeight(
  targetTop: number,
  contentEnd: number,
  clientHeight: number,
): number {
  const clampedTargetTop = Math.max(0, targetTop);
  if (clampedTargetTop === 0) return 0;

  return Math.max(0, Math.ceil(
    clampedTargetTop + clientHeight - Math.max(0, contentEnd),
  ));
}

// Older history, page by page. The cursor of the older page asked for last is
// kept until the next cursor renders: the page lands, and loadingOlderRef
// clears, a moment before that render, and an observer report in between still
// holds this cursor.

/** Loads the older page before `before`, noting it as the page asked for last. */
export async function loadOlderHistoryPage<T>(
  requestedCursorRef: { current: string | null },
  before: string,
  load: () => Promise<T>,
): Promise<T> {
  requestedCursorRef.current = before;
  const context = await load();
  // Nothing landed, so the same page may be asked for again.
  if (!context && requestedCursorRef.current === before) requestedCursorRef.current = null;
  return context;
}

/** A new cursor rendered: forget the page asked for unless it is that one. */
export function forgetRequestedCursor(requestedCursorRef: { current: string | null }, historyCursor: string | null | undefined): void {
  // A reloaded history can come back to a cursor asked for before.
  if (historyCursor !== requestedCursorRef.current) requestedCursorRef.current = null;
}

/** What the sentinel at the top of the message list acts on when it comes into view. */
export interface HistorySentinelState {
  container: { scrollHeight: number; scrollTop: number };
  loadingOlderRef: { current: boolean };
  prevScrollDistanceRef: { current: number | null };
  requestedCursorRef: { current: string | null };
  hasEarlierMessages: boolean;
  historyCursor: string | null | undefined;
  /** Read when the sentinel shows. */
  sessionId: () => string | null | undefined;
  setVisibleCount: (update: (current: number) => number) => void;
  loadOlderPage: (sessionId: string, before: string) => Promise<unknown>;
}

/** The sentinel's IntersectionObserver report: widen the window, or load the next page of older messages. */
export function onHistorySentinel(entries: readonly { isIntersecting: boolean }[], state: HistorySentinelState): void {
  const { container, loadingOlderRef, prevScrollDistanceRef } = state;
  if (!entries[0]?.isIntersecting) return;
  // Skip while a page is already loading.
  if (loadingOlderRef.current) return;
  if (!state.hasEarlierMessages) {
    // Everything is loaded, yet the sentinel shows: the messages render as
    // more rows than the window holds (an answer and its thinking are
    // two), so widen the window. The observer is renewed with it, in case
    // the sentinel stays in view.
    prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
    state.setVisibleCount((current) => getNextVisibleCount(current));
    return;
  }
  // Fetch the previous page from the server and prepend it (loadContext
  // handles prepend + scroll anchoring).
  const oldestId = state.historyCursor;
  // Its page already landed; the next cursor has not rendered yet.
  if (!oldestId || oldestId === state.requestedCursorRef.current) return;
  const sid = state.sessionId();
  if (!sid) return;
  loadingOlderRef.current = true;
  prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
  void state.loadOlderPage(sid, oldestId).finally(() => {
    loadingOlderRef.current = false;
  });
}
