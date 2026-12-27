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

/**
 * Where the reader is while rows are about to land above them: the entry row at
 * the top of the view, named by its entry id rather than its DOM node, and its
 * offset from the view's top. A page that lands brings the turn's missing anchor
 * and merges a leading segment into it, so React rebuilds that segment's DOM
 * row; the entry id finds the row wherever it is. A reader at the tail (rows
 * keep landing below them) falls back to the distance from the bottom, and so
 * does a view with no entry row in it.
 */
export interface ScrollAnchor {
  entryId: string | null;
  offset: number;
  distance: number;
}

/** The reader's place in the transcript, to put back once rows land above it. */
export function captureScrollAnchor(container: Element, rows: Element): ScrollAnchor {
  const { scrollTop, clientHeight, scrollHeight } = container;
  const distance = captureScrollDistance(scrollHeight, scrollTop);
  const fromTheBottom = { entryId: null, offset: 0, distance };
  if (isScrollAtTail(scrollTop, clientHeight, scrollHeight)) return fromTheBottom;
  const viewportTop = container.getBoundingClientRect().top;
  for (const row of Array.from(rows.children)) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= viewportTop + 1) continue;
    const entryId = (row as HTMLElement).dataset.entryId;
    if (entryId) return { entryId, offset: rect.top - viewportTop, distance };
  }
  return fromTheBottom;
}

/** Puts the reader back where they were: their entry row, else by the distance from the bottom. */
export function restoreScrollAnchor(container: Element, rows: Element, anchor: ScrollAnchor): void {
  const row = anchor.entryId
    ? Array.from(rows.children).find((child) => (child as HTMLElement).dataset.entryId === anchor.entryId)
    : undefined;
  if (row) {
    container.scrollTop = Math.max(
      0,
      row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - anchor.offset,
    );
    return;
  }
  container.scrollTop = restoreScrollTop(container.scrollHeight, anchor.distance);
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

/** A stretch of the active branch: its messages, their entry ids, and what is above it. */
export interface HistoryWindow {
  messages: readonly unknown[];
  entryIds: readonly string[];
  oldestEntryId: string | null;
  hasMore: boolean;
  turnsBefore: number;
}

/**
 * A new read of the branch, starting where the loaded history starts: a reader
 * up there keeps their place, with nothing gone or added above them. What is
 * above an entry never changes, so the loaded part stands as it is. A read that
 * shares no entry with it (another branch, more new messages than one read
 * holds) stays as it came.
 */
export function fromLoadedStart<W extends HistoryWindow>(read: W, loaded: Pick<W, keyof HistoryWindow>): W {
  const above = loaded.entryIds.indexOf(read.entryIds[0]);
  const extra = read.entryIds.indexOf(loaded.entryIds[0]);
  if (above < 0 && extra < 0) return read;
  return {
    ...read,
    messages: [...loaded.messages.slice(0, Math.max(above, 0)), ...read.messages.slice(Math.max(extra, 0))],
    entryIds: [...loaded.entryIds.slice(0, Math.max(above, 0)), ...read.entryIds.slice(Math.max(extra, 0))],
    oldestEntryId: loaded.oldestEntryId,
    hasMore: loaded.hasMore,
    turnsBefore: loaded.turnsBefore,
  };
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
  loadingOlderRef: { current: boolean };
  /** Notes where the reader is, to put them back once rows land above them. */
  captureScrollAnchor: () => void;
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
  const { loadingOlderRef } = state;
  if (!entries[0]?.isIntersecting) return;
  // Skip while a page is already loading.
  if (loadingOlderRef.current) return;
  if (!state.hasEarlierMessages) {
    // Everything is loaded, yet the sentinel shows: the messages render as
    // more rows than the window holds (an answer and its thinking are
    // two), so widen the window. The observer is renewed with it, in case
    // the sentinel stays in view.
    state.captureScrollAnchor();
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
  state.captureScrollAnchor();
  void state.loadOlderPage(sid, oldestId).finally(() => {
    loadingOlderRef.current = false;
  });
}
