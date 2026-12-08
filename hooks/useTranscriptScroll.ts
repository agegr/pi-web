"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  CHAT_SCROLL_REATTACH_TOLERANCE,
  CHAT_SCROLL_TAIL_TOLERANCE,
  getLiveFollowAttached,
  shouldShowScrollToLatest,
} from "@/lib/chat-lazy-load";

// The chat transcript's scroll: the initial jump to the newest message, the live follow of a
// streaming reply while the reader is at the tail, the sent prompt anchored at the top while
// its reply streams, the turn's question scrolled to the top when the run ends, and the "scroll
// to latest" button. The session hook tells it when a prompt was sent (`anchorPrompt`), when
// streamed output arrived (`followLiveOutput`) and when a run ended (`showTurnQuestion`); the
// rest it reads from the transcript's own scroll container.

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
  /** Open on the last question, at the top of the view, instead of at the tail. */
  openOnQuestion?: boolean;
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
  scrollToMessage: (element: HTMLElement, viewportOffset?: number) => void;
  scrollUserMsgToTop: () => void;
  /** A prompt was sent: scroll its message to the top once it renders, and hold it there. */
  anchorPrompt: () => void;
  /** Streamed output arrived: follow it if the reader is at the tail. */
  followLiveOutput: () => void;
  /**
   * A run ended: the reader followed it to the end, so the turn's question is scrolled to the
   * top, its answer read from there. One who scrolled away from the run keeps their place.
   */
  showTurnQuestion: () => void;
}

export function useTranscriptScroll({
  messageCount,
  loading,
  agentRunning,
  agentRunningRef,
  deferInitialScroll,
  openOnQuestion = false,
}: UseTranscriptScrollOptions): TranscriptScroll {
  const [promptAnchorActive, setPromptAnchorActive] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const initialScrollDoneRef = useRef(deferInitialScroll);
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const previousScrollTopRef = useRef(0);
  const liveFollowFrameRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  // Scrolls still owed to a run that just ended: the turn folds on screen, then the read after
  // it replaces the rows around the question.
  const pendingQuestionScrollsRef = useRef(0);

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

  /** The last user message's row at the top of the view; false when it is not rendered. */
  const scrollUserMsgToTop = useCallback((): boolean => {
    const container = scrollContainerRef.current;
    const el = lastUserMsgRef.current;
    if (!container || !el) return false;
    const elAbsTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.min(Math.max(0, elAbsTop - 16), maxScrollTop);

    cancelLiveFollow();
    container.scrollTo({ top: targetTop, behavior: "auto" });
    previousScrollTopRef.current = container.scrollTop;
    // The prompt's reply streams below it from here, so the live follow stays attached.
    isNearBottomRef.current = true;
    return true;
  }, [cancelLiveFollow]);

  const showTurnQuestion = useCallback(() => {
    // Only a reader who followed the run to its end is moved: one who scrolled away from it is
    // reading somewhere else and keeps that place.
    if (!isNearBottomRef.current) return;
    pendingQuestionScrollsRef.current = 2;
  }, []);

  const handleScrollPositionChange = useCallback(() => {
    const container = scrollContainerRef.current;
    if (container) {
      const { scrollTop, clientHeight, scrollHeight } = container;
      const isAgentRunning = agentRunningRef.current;
      const wasAttached = isNearBottomRef.current;
      const isAttached = getLiveFollowAttached(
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
    // A run of its own takes the transcript back: what it streams is read at the tail.
    if (agentRunning) pendingQuestionScrollsRef.current = 0;
  }, [agentRunning]);

  useLayoutEffect(() => {
    if (messageCount > 0) {
      if (pendingScrollToUserRef.current) {
        pendingScrollToUserRef.current = false;
        initialScrollDoneRef.current = true;
        scrollUserMsgToTop();
      } else if (!initialScrollDoneRef.current) {
        initialScrollDoneRef.current = true;
        // Opening on the question, whose row comes with the first page; at the tail otherwise.
        if (openOnQuestion && scrollUserMsgToTop()) {
          isNearBottomRef.current = false;
          pendingQuestionScrollsRef.current = 1;
        } else {
          scrollToBottom("instant");
        }
      } else if (pendingQuestionScrollsRef.current > 0) {
        pendingQuestionScrollsRef.current -= 1;
        // The reader is at the question now, not at the tail: a later message does not drag
        // them back down.
        if (scrollUserMsgToTop()) isNearBottomRef.current = false;
      } else if (!agentRunningRef.current && isNearBottomRef.current) {
        scrollToBottom("auto");
      }
    }
  }, [messageCount, agentRunning, agentRunningRef, openOnQuestion, scrollToBottom, scrollUserMsgToTop]);

  // A follow still waiting for its frame when the chat closes.
  useEffect(() => cancelLiveFollow, [cancelLiveFollow]);

  return {
    scrollContainerRef,
    lastUserMsgRef,
    showScrollToBottom,
    promptAnchorActive,
    scrollToBottom,
    scrollToLatest,
    scrollToMessage,
    scrollUserMsgToTop,
    anchorPrompt,
    followLiveOutput,
    showTurnQuestion,
  };
}
