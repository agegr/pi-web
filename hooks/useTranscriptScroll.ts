"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  CHAT_SCROLL_REATTACH_TOLERANCE,
  CHAT_SCROLL_TAIL_TOLERANCE,
  getLiveFollowAttached,
  isScrollAtTail,
  shouldShowScrollToLatest,
} from "@/lib/chat-lazy-load";

// The chat transcript's scroll: the initial jump to the newest message, the live follow of a
// streaming reply while the reader is at the tail, the sent prompt anchored at the top while
// its reply streams, and the "scroll to latest" button. The session hook tells it when a prompt
// was sent (`anchorPrompt`) and when streamed output arrived (`followLiveOutput`); the rest it
// reads from the transcript's own scroll container.

/** How much of the page before stays in view when a page key scrolls, in pixels. */
const PAGE_SCROLL_OVERLAP = 60;

export interface UseTranscriptScrollOptions {
  /** How many messages the transcript holds: a change scrolls (to the prompt, or the tail). */
  messageCount: number;
  /** The session is loading: the scroll container is not rendered yet. */
  loading: boolean;
  agentRunning: boolean;
  /**
   * Whether a run is under way, as the session hook keeps it: set as a prompt is sent, ahead
   * of the render `agentRunning` arrives with.
   */
  agentRunningRef: RefObject<boolean>;
  /** A saved scroll position will be restored: skip the first jump to the newest message. */
  deferInitialScroll: boolean;
}

export interface TranscriptScroll {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  /** The last user message's row, which a sent prompt is scrolled to the top of the view. */
  lastUserMsgRef: RefObject<HTMLDivElement | null>;
  showScrollToBottom: boolean;
  /** The sent prompt is held at the top of the view while its reply streams below it. */
  promptAnchorActive: boolean;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  /** The "scroll to latest" button: back to the tail, following what streams there from now on. */
  scrollToLatest: () => void;
  /** The composer's PageUp and PageDown: a page of the transcript, less a few lines kept in view. */
  scrollByPage: (direction: "up" | "down") => void;
  scrollToMessage: (element: HTMLElement, viewportOffset?: number) => void;
  /** A jump the reader asked for (the minimap's): the live follow lets go of the tail as it starts. */
  jumpTo: (top: number, behavior: ScrollBehavior) => void;
  scrollUserMsgToTop: () => void;
  /** A prompt was sent: scroll its message to the top once it renders, and hold it there. */
  anchorPrompt: () => void;
  /** Streamed output arrived: follow it if the reader is at the tail. */
  followLiveOutput: () => void;
  /** Whether the reader has scrolled up from the tail: what they read must stay where it is. */
  isReadingHistory: () => boolean;
}

export function useTranscriptScroll({
  messageCount,
  loading,
  agentRunning,
  agentRunningRef,
  deferInitialScroll,
}: UseTranscriptScrollOptions): TranscriptScroll {
  const [promptAnchorActive, setPromptAnchorActive] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const initialScrollDoneRef = useRef(deferInitialScroll);
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const previousScrollTopRef = useRef(0);
  /** Where a jump away from the tail started, until the view has left the tail. */
  const jumpStartRef = useRef<number | null>(null);
  const liveFollowFrameRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const cancelLiveFollow = useCallback(() => {
    if (liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = scrollContainerRef.current;
    if (!container) return;
    // Scroll the chat container itself instead of scrolling a sentinel element
    // into view: that propagates to every scrollable ancestor, and on mobile
    // the keyboard-shifted document layer visibly jumps the whole app while
    // streaming content follows the tail.
    container.scrollTo({ top: container.scrollHeight, behavior });
    previousScrollTopRef.current = container.scrollTop;
  }, []);

  const scrollToLatest = useCallback(() => {
    // The reader asked for the tail, so the live follow attaches now, as if they had scrolled
    // there. Left to the scroll events, it would not: a smooth scroll ends where the bottom was
    // when it started, and a reply that grew meanwhile leaves it short of the reattach
    // tolerance. Attached, the scroll down keeps it so, and the next output reaches the bottom.
    isNearBottomRef.current = true;
    scrollToBottom("smooth");
  }, [scrollToBottom]);

  const jumpTo = useCallback((top: number, behavior: ScrollBehavior) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    // Left to the scroll events, the live follow would let go too late: the first frame of a
    // smooth scroll moves a few pixels, still at the tail by its tolerance, and the next output
    // scrolled back down and ended the jump there.
    const { scrollTop, clientHeight, scrollHeight } = container;
    cancelLiveFollow();
    isNearBottomRef.current = isScrollAtTail(top, clientHeight, scrollHeight);
    jumpStartRef.current = isNearBottomRef.current ? null : scrollTop;
    previousScrollTopRef.current = scrollTop;
    container.scrollTo({ top: Math.max(0, top), behavior });
  }, [cancelLiveFollow]);

  const scrollByPage = useCallback((direction: "up" | "down") => {
    const container = scrollContainerRef.current;
    if (!container) return;
    // At once, as the reader's own scroll: its scroll event detaches or attaches the live follow,
    // and a held key loses no page to a smooth scroll still on its way.
    const page = Math.max(1, container.clientHeight - PAGE_SCROLL_OVERLAP);
    container.scrollTo({ top: container.scrollTop + (direction === "up" ? -page : page), behavior: "instant" });
  }, []);

  const followLiveOutput = useCallback(() => {
    // Live-follow the streaming output only when the user is already near
    // the bottom of the message list. If they scrolled up, leave them there.
    if (!pendingScrollToUserRef.current && isNearBottomRef.current && liveFollowFrameRef.current === null) {
      // Defer the scroll so React has time to update the DOM with the new
      // streaming content; otherwise the scroll may target stale layout.
      liveFollowFrameRef.current = requestAnimationFrame(() => {
        liveFollowFrameRef.current = null;
        if (isNearBottomRef.current) scrollToBottom("auto");
      });
    }
  }, [scrollToBottom]);

  const isReadingHistory = useCallback(() => !isNearBottomRef.current, []);

  const anchorPrompt = useCallback(() => {
    pendingScrollToUserRef.current = true;
    setPromptAnchorActive(true);
  }, []);

  const scrollToMessage = useCallback((element: HTMLElement, viewportOffset = 16) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    cancelLiveFollow();
    initialScrollDoneRef.current = true;
    pendingScrollToUserRef.current = false;
    isNearBottomRef.current = false;
    setPromptAnchorActive(false);
    container.scrollTo({
      top: element.getBoundingClientRect().top
        - container.getBoundingClientRect().top
        + container.scrollTop
        - viewportOffset,
      behavior: "instant",
    });
    previousScrollTopRef.current = container.scrollTop;
  }, [cancelLiveFollow]);

  const scrollUserMsgToTop = useCallback(() => {
    const container = scrollContainerRef.current;
    const el = lastUserMsgRef.current;
    if (!container || !el) return;
    const elAbsTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.min(Math.max(0, elAbsTop - 16), maxScrollTop);

    cancelLiveFollow();
    isNearBottomRef.current = true;
    previousScrollTopRef.current = targetTop;
    container.scrollTo({ top: targetTop, behavior: "auto" });
  }, [cancelLiveFollow]);

  const handleScrollPositionChange = useCallback(() => {
    const container = scrollContainerRef.current;
    if (container) {
      const { scrollTop, clientHeight, scrollHeight } = container;
      const isAgentRunning = agentRunningRef.current;
      const wasAttached = isNearBottomRef.current;
      // The first scroll events of a jump, or one from before it, still find the view at the tail.
      const jumpLeaving = !wasAttached && jumpStartRef.current !== null
        && scrollTop <= jumpStartRef.current && isScrollAtTail(scrollTop, clientHeight, scrollHeight);
      if (!jumpLeaving) jumpStartRef.current = null;
      const isAttached = !jumpLeaving && getLiveFollowAttached(
        wasAttached,
        previousScrollTopRef.current,
        scrollTop,
        clientHeight,
        scrollHeight,
        isAgentRunning
          ? CHAT_SCROLL_REATTACH_TOLERANCE
          : CHAT_SCROLL_TAIL_TOLERANCE,
      );
      isNearBottomRef.current = isAttached;
      previousScrollTopRef.current = scrollTop;
      const shouldShow = shouldShowScrollToLatest(scrollTop, clientHeight, scrollHeight);
      setShowScrollToBottom((previous) => (previous === shouldShow ? previous : shouldShow));
      if (!wasAttached && isAttached && isAgentRunning) {
        scrollToBottom("auto");
      } else if (!isAttached) {
        cancelLiveFollow();
      }
    }
  }, [agentRunningRef, cancelLiveFollow, scrollToBottom]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    previousScrollTopRef.current = container.scrollTop;
    container.addEventListener("scroll", handleScrollPositionChange, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScrollPositionChange);
    };
  }, [messageCount, loading, handleScrollPositionChange]);

  useEffect(() => {
    if (!agentRunning) setPromptAnchorActive(false);
  }, [agentRunning]);

  useLayoutEffect(() => {
    if (messageCount > 0) {
      if (pendingScrollToUserRef.current) {
        pendingScrollToUserRef.current = false;
        initialScrollDoneRef.current = true;
        scrollUserMsgToTop();
      } else if (!initialScrollDoneRef.current) {
        initialScrollDoneRef.current = true;
        scrollToBottom("instant");
      } else if (!agentRunningRef.current && isNearBottomRef.current) {
        scrollToBottom("auto");
      }
    }
  }, [messageCount, agentRunning, agentRunningRef, scrollToBottom, scrollUserMsgToTop]);

  // A shorter view keeps a reader at the tail there: the Agents strip comes with the session
  // list, after a chat that did not wait for it, and took the last line's height. Not while the
  // sent prompt is held at the top: its spacer follows the height. A new chat has no container
  // until its first message.
  const hasMessages = messageCount > 0;
  useEffect(() => {
    if (promptAnchorActive) return;
    const container = scrollContainerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    let height = container.clientHeight;
    const observer = new ResizeObserver(() => {
      const shorter = container.clientHeight < height;
      // Measured, as the ref only moves with a scroll: a card opened at the tail grows the
      // transcript under it, and the composer's next line took its reader to the end.
      const wasAtTail = isScrollAtTail(container.scrollTop, height, container.scrollHeight);
      height = container.clientHeight;
      // A hidden chat has no height, and its place comes back with it.
      if (shorter && wasAtTail && height > 0 && isNearBottomRef.current && !pendingScrollToUserRef.current) scrollToBottom("instant");
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [loading, hasMessages, promptAnchorActive, scrollToBottom]);

  // A follow still waiting for its frame when the chat closes.
  useEffect(() => cancelLiveFollow, [cancelLiveFollow]);

  return {
    scrollContainerRef,
    lastUserMsgRef,
    showScrollToBottom,
    promptAnchorActive,
    scrollToBottom,
    scrollToLatest,
    scrollByPage,
    scrollToMessage,
    jumpTo,
    scrollUserMsgToTop,
    anchorPrompt,
    followLiveOutput,
    isReadingHistory,
  };
}
