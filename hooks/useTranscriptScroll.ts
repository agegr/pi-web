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
// its reply streams, the last question held at the top once a turn has ended or a session is
// opened, and the "scroll to latest" button. The session hook tells it when a prompt was sent
// (`anchorPrompt`) and when streamed output arrived (`followLiveOutput`); the rest it reads
// from the transcript's own scroll container.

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
  /** Open with the last user message at the top of the view instead of at the tail. */
  openOnQuestion?: boolean;
}

export interface TranscriptScroll {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  /** The last user message's row, which a sent prompt is scrolled to the top of the view. */
  lastUserMsgRef: RefObject<HTMLDivElement | null>;
  showScrollToBottom: boolean;
  /** The sent prompt is held at the top of the view while its reply streams below it. */
  promptAnchorActive: boolean;
  /** The last user message is held at the top of the view: the answer is read from its start. */
  questionAtTop: boolean;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  /** The "scroll to latest" button: back to the tail, following what streams there from now on. */
  scrollToLatest: () => void;
  scrollToMessage: (element: HTMLElement, viewportOffset?: number) => void;
  scrollUserMsgToTop: () => void;
  /** A prompt was sent: scroll its message to the top once it renders, and hold it there. */
  anchorPrompt: () => void;
  /** Streamed output arrived: follow it if the reader is at the tail. */
  followLiveOutput: () => void;
  /** A turn ended: hold its question at the top, unless the reader scrolled away from the run. */
  requestQuestionAtTop: () => void;
  /** Let go of the question: the transcript keeps the place it has. */
  releaseQuestionAtTop: () => void;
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
  const [questionAtTop, setQuestionAtTop] = useState(openOnQuestion);
  // Read in the scroll handler and in layout effects, which must see a release at once.
  const questionAtTopRef = useRef(openOnQuestion);
  const initialScrollDoneRef = useRef(deferInitialScroll);
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const previousScrollTopRef = useRef(0);
  const liveFollowFrameRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const releaseQuestionAtTop = useCallback(() => {
    if (!questionAtTopRef.current) return;
    questionAtTopRef.current = false;
    setQuestionAtTop(false);
  }, []);

  const requestQuestionAtTop = useCallback(() => {
    // Only a reader who followed the run to its end is moved: one who scrolled away from it
    // is reading somewhere else and keeps that place.
    if (!isNearBottomRef.current || questionAtTopRef.current) return;
    questionAtTopRef.current = true;
    setQuestionAtTop(true);
  }, []);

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
    releaseQuestionAtTop();
    isNearBottomRef.current = true;
    scrollToBottom("smooth");
  }, [releaseQuestionAtTop, scrollToBottom]);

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
    releaseQuestionAtTop();
    pendingScrollToUserRef.current = true;
    setPromptAnchorActive(true);
  }, [releaseQuestionAtTop]);

  const scrollToMessage = useCallback((element: HTMLElement, viewportOffset = 16) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    cancelLiveFollow();
    releaseQuestionAtTop();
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
  }, [cancelLiveFollow, releaseQuestionAtTop]);

  /** Scrolls the last user message to the top of the view; null when its row is not rendered. */
  const userMsgTop = useCallback((): number | null => {
    const container = scrollContainerRef.current;
    const el = lastUserMsgRef.current;
    if (!container || !el) return null;
    const elAbsTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.min(Math.max(0, elAbsTop - 16), maxScrollTop);

    cancelLiveFollow();
    container.scrollTo({ top: targetTop, behavior: "auto" });
    return targetTop;
  }, [cancelLiveFollow]);

  const scrollUserMsgToTop = useCallback(() => {
    const targetTop = userMsgTop();
    if (targetTop === null) return;
    // The prompt's reply streams below it from here, so the live follow stays attached.
    isNearBottomRef.current = true;
    previousScrollTopRef.current = targetTop;
  }, [userMsgTop]);

  const holdUserMsgAtTop = useCallback(() => {
    if (userMsgTop() === null) return;
    initialScrollDoneRef.current = true;
    // Nothing follows: the reader is at the question, and stays there until they scroll.
    isNearBottomRef.current = false;
    previousScrollTopRef.current = scrollContainerRef.current?.scrollTop ?? 0;
  }, [userMsgTop]);

  const handleScrollPositionChange = useCallback(() => {
    const container = scrollContainerRef.current;
    if (container) {
      const { scrollTop, clientHeight, scrollHeight } = container;
      // A scroll this hook did not make is the reader's own (or the minimap's): the question
      // lets go, so nothing pulls the reader back to it. Without its row on screen — the older
      // pages that hold it are still coming in, and the transcript is hidden — nothing moved
      // under the reader.
      if (scrollTop !== previousScrollTopRef.current && lastUserMsgRef.current) releaseQuestionAtTop();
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
  }, [agentRunningRef, cancelLiveFollow, lastUserMsgRef, releaseQuestionAtTop, scrollToBottom]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    previousScrollTopRef.current = container.scrollTop;
    container.addEventListener("scroll", handleScrollPositionChange, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScrollPositionChange);
    };
  }, [messageCount, loading, handleScrollPositionChange]);

  const wasRunningRef = useRef(agentRunning);
  useEffect(() => {
    const started = !wasRunningRef.current && agentRunning;
    wasRunningRef.current = agentRunning;
    if (!agentRunning) setPromptAnchorActive(false);
    // A run of its own (an extension's, another device's) takes the transcript back: what
    // streams from here is read at the tail.
    if (started) releaseQuestionAtTop();
  }, [agentRunning, releaseQuestionAtTop]);

  useLayoutEffect(() => {
    if (messageCount > 0) {
      if (pendingScrollToUserRef.current) {
        pendingScrollToUserRef.current = false;
        initialScrollDoneRef.current = true;
        scrollUserMsgToTop();
      } else if (!initialScrollDoneRef.current) {
        initialScrollDoneRef.current = true;
        // The question holds itself below; until its row is loaded the tail is where the
        // transcript is, hidden while the older pages that hold the question come in.
        if (!questionAtTopRef.current || !lastUserMsgRef.current) scrollToBottom("instant");
      } else if (!agentRunningRef.current && isNearBottomRef.current && !questionAtTopRef.current) {
        scrollToBottom("auto");
      }
    }
  }, [messageCount, agentRunning, agentRunningRef, scrollToBottom, scrollUserMsgToTop]);

  // While the question is held, every commit puts it back at the top: a reload replaces the
  // rows around it, and the run's own reload narrows the window to the newest page.
  useLayoutEffect(() => {
    if (!questionAtTopRef.current || agentRunningRef.current) return;
    holdUserMsgAtTop();
  });

  // A follow still waiting for its frame when the chat closes.
  useEffect(() => cancelLiveFollow, [cancelLiveFollow]);

  return {
    scrollContainerRef,
    lastUserMsgRef,
    showScrollToBottom,
    promptAnchorActive,
    questionAtTop,
    scrollToBottom,
    scrollToLatest,
    scrollToMessage,
    scrollUserMsgToTop,
    anchorPrompt,
    followLiveOutput,
    requestQuestionAtTop,
    releaseQuestionAtTop,
  };
}
