"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { hasTurnRef, isHiddenCustomMessage, splitFinalAssistantBlocks } from "@/lib/message-display";
import type { AgentMessage, AssistantMessage, CustomMessage, TextContent, UserMessage } from "@/lib/types";

export interface AssistantPreview {
  markdown: string;
  element: HTMLDivElement | null;
}

export interface TurnInfo {
  userMessage: UserMessage | CustomMessage;
  assistantPreviews: AssistantPreview[];
  scrollTop: number | null;
  /** Tool calls issued anywhere in this turn's assistant replies. */
  toolCount: number;
  /** pi's entry labels on this turn's messages, in order. */
  labels: string[];
}

export interface NodeInfo {
  topRatio: number;
  targetTurn: TurnInfo;
  index: number;
}

export function getUserPreview(message: UserMessage | CustomMessage): string {
  if (typeof message.content === "string") return message.content.trim();
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/** Tool calls in one assistant message. A reply can both answer and call
 *  tools, so this counts blocks rather than text-less messages. */
export function countToolCalls(message: AgentMessage | Partial<AgentMessage>): number {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return 0;
  return message.content.reduce(
    (total, block) => total + (block.type === "toolCall" ? 1 : 0),
    0,
  );
}

export function getAssistantAnswerMarkdown(message: AgentMessage | Partial<AgentMessage>): string {
  if (message.role !== "assistant") return "";
  const { answerBlocks } = splitFinalAssistantBlocks(message as AssistantMessage);
  return answerBlocks
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n\n")
    .trim();
}

function createTurnNodes(turns: TurnInfo[]): NodeInfo[] {
  return turns.map((turn, index) => ({
    topRatio: 0,
    targetTurn: turn,
    index,
  }));
}

const NAVIGATION_ACTIVE_LOCK_MS = 1600;
const MEASURE_THROTTLE_MS = 150;

interface PendingNavigation {
  nodeIndex: number;
  target: "user" | "assistant" | "heading";
  assistantIndex?: number;
  headingIndex?: number;
}

export interface TurnNavigationOptions {
  messages: AgentMessage[];
  /** ChatWindow's getTurnAnchors() over `messages`: the turns are grouped and refs read as it renders. */
  turnAnchors: readonly boolean[];
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  scrollContainer: RefObject<HTMLDivElement | null>;
  /** The reply being streamed, read when the turns are measured: it never re-renders navigation. */
  getStreamingMessage: () => Partial<AgentMessage> | null;
  /** The target is outside the rendered window: render more messages so it can be measured. */
  onRevealHistory: () => void;
  /** False while a phone's turn sheet is closed; a pending jump keeps measuring until it lands. */
  active?: boolean;
  /** Each message's entry labels, index for index with `messages` (lib/entry-labels.ts). */
  messageLabels?: readonly (readonly string[] | undefined)[];
}

export interface TurnNavigation {
  allNodes: NodeInfo[];
  activeIndex: number | null;
  /** The transcript scrolls more than one viewport: the desktop rail has something to show. */
  visible: boolean;
  scrollToNode(node: NodeInfo, behavior: ScrollBehavior): void;
  scrollToAssistant(node: NodeInfo, assistantIndex: number): void;
  scrollToHeading(node: NodeInfo, assistantIndex: number, headingIndex: number): void;
}

/**
 * Measures a transcript's turns and turns their anchors into jump targets. Shared by the
 * desktop minimap rail and the phone's turn sheet so both group, number and jump the same way.
 */
export function useTurnNavigation({
  messages,
  turnAnchors,
  messageRefs,
  scrollContainer,
  getStreamingMessage,
  onRevealHistory,
  active = true,
  messageLabels,
}: TurnNavigationOptions): TurnNavigation {
  const [allNodes, setAllNodes] = useState<NodeInfo[]>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);

  const allNodesRef = useRef<NodeInfo[]>([]);
  const activeNodeLockRef = useRef<{ index: number; until: number } | null>(null);
  const pendingNavigationRef = useRef<PendingNavigation | null>(null);
  const measureThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const turnAnchorsRef = useRef(turnAnchors);
  turnAnchorsRef.current = turnAnchors;
  const messageLabelsRef = useRef(messageLabels);
  messageLabelsRef.current = messageLabels;

  const lockActiveNode = useCallback((index: number) => {
    activeNodeLockRef.current = {
      index,
      until: Date.now() + NAVIGATION_ACTIVE_LOCK_MS,
    };
    setActiveIndex(index);
  }, []);

  const syncActiveNode = useCallback((scrollEl: HTMLDivElement, nextNodes: NodeInfo[]) => {
    const activeLock = activeNodeLockRef.current;
    if (activeLock && Date.now() < activeLock.until) {
      setActiveIndex(activeLock.index);
      return;
    }
    activeNodeLockRef.current = null;

    const measuredNodes = nextNodes.filter((node) => node.targetTurn.scrollTop !== null);
    if (measuredNodes.length === 0) {
      setActiveIndex(null);
      return;
    }
    const focusTop = scrollEl.scrollTop + scrollEl.clientHeight * 0.3;
    const nextActiveNode = measuredNodes.reduce((bestNode, node) => (
      Math.abs((node.targetTurn.scrollTop ?? 0) - focusTop)
        < Math.abs((bestNode.targetTurn.scrollTop ?? 0) - focusTop)
        ? node
        : bestNode
    ), measuredNodes[0]);
    setActiveIndex(nextActiveNode.index);
  }, []);

  const updateScroll = useCallback(() => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    setVisible(scrollEl.scrollHeight - scrollEl.clientHeight > 20);
    syncActiveNode(scrollEl, allNodesRef.current);
  }, [scrollContainer, syncActiveNode]);

  const measureNow = useCallback(() => {
    if (measureThrottleRef.current) {
      clearTimeout(measureThrottleRef.current);
      measureThrottleRef.current = null;
    }
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;

    const refs = messageRefs.current;
    const containerRect = scrollEl.getBoundingClientRect();
    const turns: TurnInfo[] = [];
    let refIndex = 0;
    let currentTurn: TurnInfo | null = null;

    const streamingMessage = getStreamingMessage();
    const allMessages: (AgentMessage | Partial<AgentMessage>)[] = streamingMessage
      ? [...messagesRef.current, streamingMessage]
      : messagesRef.current;
    for (const [messageIdx, message] of allMessages.entries()) {
      // The streaming reply, past `messages`, is never an anchor.
      const isAnchor = turnAnchorsRef.current[messageIdx] === true;
      const labels = messageLabelsRef.current?.[messageIdx];
      if (!isAnchor && message.role !== "assistant") {
        // Neither a turn nor a reply (a tool result, a shell command): its labels count in its turn.
        if (labels) currentTurn?.labels.push(...labels);
        continue;
      }
      // ChatWindow's refs, in the same order: a hidden anchor renders nothing and has none.
      let element: HTMLDivElement | null = null;
      if (hasTurnRef(message, isAnchor)) {
        element = refs?.[refIndex] ?? null;
        refIndex++;
      }

      if (isAnchor) {
        currentTurn = null;
        const elementRect = element?.getBoundingClientRect();
        currentTurn = {
          userMessage: message as UserMessage | CustomMessage,
          assistantPreviews: [],
          scrollTop: elementRect
            ? elementRect.top - containerRect.top + scrollEl.scrollTop
            : null,
          toolCount: 0,
          labels: labels ? [...labels] : [],
        };
        turns.push(currentTurn);
        continue;
      }

      if (!currentTurn) continue;
      // A turn a hidden message opened starts where its first reply shows.
      if (currentTurn.scrollTop === null && element && isHiddenCustomMessage(currentTurn.userMessage)) {
        currentTurn.scrollTop = element.getBoundingClientRect().top - containerRect.top + scrollEl.scrollTop;
      }
      if (labels) currentTurn.labels.push(...labels);
      currentTurn.toolCount += countToolCalls(message);
      const answerMarkdown = getAssistantAnswerMarkdown(message);
      if (answerMarkdown) {
        currentTurn.assistantPreviews.push({
          markdown: answerMarkdown,
          element,
        });
      }
    }

    const nextNodes = createTurnNodes(turns);
    allNodesRef.current = nextNodes;
    setAllNodes(nextNodes);
    setVisible(scrollEl.scrollHeight - scrollEl.clientHeight > 20);
    syncActiveNode(scrollEl, nextNodes);

    const pendingNavigation = pendingNavigationRef.current;
    const pendingNode = pendingNavigation
      ? nextNodes[pendingNavigation.nodeIndex]
      : null;
    if (pendingNavigation && pendingNode) {
      const assistant = pendingNavigation.assistantIndex === undefined
        ? null
        : pendingNode.targetTurn.assistantPreviews[pendingNavigation.assistantIndex];
      let targetTop: number | null = pendingNode.targetTurn.scrollTop;
      if (pendingNavigation.target === "assistant") {
        const assistantRect = assistant?.element?.getBoundingClientRect();
        targetTop = assistantRect
          ? assistantRect.top - containerRect.top + scrollEl.scrollTop
          : null;
      } else if (pendingNavigation.target === "heading") {
        const heading = (
          pendingNavigation.headingIndex === undefined
            ? null
            : assistant?.element
              ?.querySelectorAll<HTMLElement>("h1, h2, h3")
              .item(pendingNavigation.headingIndex)
        );
        const headingRect = heading?.getBoundingClientRect();
        targetTop = headingRect
          ? headingRect.top - containerRect.top + scrollEl.scrollTop
          : null;
      }
      if (targetTop === null) return;
      pendingNavigationRef.current = null;
      setPending(false);
      lockActiveNode(pendingNode.index);
      const targetOffset = scrollEl.clientHeight * 0.3;
      scrollEl.scrollTo({ top: Math.max(0, targetTop - targetOffset), behavior: "smooth" });
    }
  }, [getStreamingMessage, lockActiveNode, messageRefs, scrollContainer, syncActiveNode]);

  const measureNodes = useCallback(() => {
    if (measureThrottleRef.current) return;
    measureThrottleRef.current = setTimeout(() => {
      measureThrottleRef.current = null;
      measureNow();
    }, MEASURE_THROTTLE_MS);
  }, [measureNow]);

  const shouldMeasure = active || pending;

  useLayoutEffect(() => {
    if (!shouldMeasure) return;
    const el = scrollContainer.current;
    if (!el) return;
    const syncLayout = () => {
      measureNodes();
      updateScroll();
    };
    const ro = new ResizeObserver(syncLayout);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    measureNow();
    updateScroll();
    return () => {
      ro.disconnect();
      if (measureThrottleRef.current) {
        clearTimeout(measureThrottleRef.current);
        measureThrottleRef.current = null;
      }
    };
  }, [shouldMeasure, measureNow, measureNodes, scrollContainer, updateScroll]);

  useEffect(() => {
    if (!shouldMeasure) return;
    const timeout = setTimeout(() => {
      measureNodes();
      updateScroll();
    }, 50);
    return () => clearTimeout(timeout);
  }, [messages.length, turnAnchors, messageLabels, shouldMeasure, measureNodes, updateScroll]);

  useEffect(() => {
    if (!active) return;
    const el = scrollContainer.current;
    if (!el) return;
    el.addEventListener("scroll", updateScroll, { passive: true });
    return () => el.removeEventListener("scroll", updateScroll);
  }, [active, scrollContainer, updateScroll]);

  const revealPending = useCallback((pendingNavigation: PendingNavigation) => {
    pendingNavigationRef.current = pendingNavigation;
    setPending(true);
    onRevealHistory();
  }, [onRevealHistory]);

  const scrollToNode = useCallback((node: NodeInfo, behavior: ScrollBehavior) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    lockActiveNode(node.index);
    if (node.targetTurn.scrollTop === null) {
      revealPending({ nodeIndex: node.index, target: "user" });
      return;
    }
    const targetTop = Math.max(
      0,
      node.targetTurn.scrollTop - scrollEl.clientHeight * 0.3,
    );
    scrollEl.scrollTo({ top: targetTop, behavior });
  }, [lockActiveNode, revealPending, scrollContainer]);

  const scrollToAssistant = useCallback((node: NodeInfo, assistantIndex: number) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const assistantElement = node.targetTurn.assistantPreviews[assistantIndex]?.element;
    if (!assistantElement) {
      revealPending({
        nodeIndex: node.index,
        target: "assistant",
        assistantIndex,
      });
      return;
    }
    const containerRect = scrollEl.getBoundingClientRect();
    const assistantRect = assistantElement.getBoundingClientRect();
    const targetTop = (
      assistantRect.top
      - containerRect.top
      + scrollEl.scrollTop
      - scrollEl.clientHeight * 0.3
    );
    lockActiveNode(node.index);
    scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [lockActiveNode, revealPending, scrollContainer]);

  const scrollToHeading = useCallback((
    node: NodeInfo,
    assistantIndex: number,
    headingIndex: number,
  ) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const answerElement = node.targetTurn.assistantPreviews[assistantIndex]?.element;
    if (!answerElement) {
      revealPending({
        nodeIndex: node.index,
        target: "heading",
        assistantIndex,
        headingIndex,
      });
      return;
    }
    const heading = answerElement.querySelectorAll<HTMLElement>("h1, h2, h3").item(headingIndex);
    if (!heading) return;
    const containerRect = scrollEl.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    const targetTop = (
      headingRect.top
      - containerRect.top
      + scrollEl.scrollTop
      - scrollEl.clientHeight * 0.3
    );
    lockActiveNode(node.index);
    scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [lockActiveNode, revealPending, scrollContainer]);

  return {
    allNodes,
    activeIndex,
    visible,
    scrollToNode,
    scrollToAssistant,
    scrollToHeading,
  };
}
