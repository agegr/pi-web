"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AgentMessage, CustomMessage } from "@/lib/types";
import { isHiddenCustomMessage } from "@/lib/message-display";
import { useI18n } from "@/hooks/useI18n";
import { getUserPreview, useTurnNavigation } from "@/hooks/useTurnNavigation";
import { focusModalPanel, listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import { AssistantOutline } from "./ChatMinimap";
import styles from "./ChatTurnPanel.module.css";

interface Props {
  open: boolean;
  onClose: () => void;
  messages: AgentMessage[];
  /** The reply being streamed, read when the turns are measured. */
  getStreamingMessage: () => Partial<AgentMessage> | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  onRevealHistory: () => void;
  /** Turns of the branch the server has not sent yet: numbers continue from it (#791). */
  turnsBefore: number;
  turnAnchors: readonly boolean[];
}

/**
 * A phone's full-screen turn navigator. The desktop minimap is a hover/drag rail;
 * a finger gets the same turns and answer outline in a screen-sized list.
 */
export const ChatTurnPanel = memo(function ChatTurnPanel({
  open,
  onClose,
  messages,
  getStreamingMessage,
  scrollContainer,
  messageRefs,
  onRevealHistory,
  turnsBefore,
  turnAnchors,
}: Props) {
  const { t } = useI18n();
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const activeRowRef = useRef<HTMLDivElement | null>(null);
  const {
    allNodes,
    activeIndex,
    scrollToNode,
    scrollToAssistant,
    scrollToHeading,
  } = useTurnNavigation({
    messages,
    turnAnchors,
    messageRefs,
    scrollContainer,
    getStreamingMessage,
    onRevealHistory,
    active: open,
  });

  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  useEffect(() => {
    if (!open) return;
    return listenForStackedDialogEscape(document, onClose);
  }, [open, onClose]);

  // Focus the panel and give focus back to the top-bar trigger when it closes.
  useLayoutEffect(() => {
    if (!open) return;
    return focusModalPanel(document, panelRef.current, { restoreTextEntry: false });
  }, [open, portalTarget]);

  // Start at the turn the reader is on, like the hover preview's auto-centering.
  useLayoutEffect(() => {
    if (!open) return;
    const body = bodyRef.current;
    const item = activeRowRef.current;
    if (!body || !item) return;
    const targetTop = item.offsetTop - (body.clientHeight - item.offsetHeight) / 2;
    body.scrollTop = Math.max(0, targetTop);
  }, [open, activeIndex, allNodes.length, portalTarget]);

  if (!open || !portalTarget) return null;

  return createPortal(
    <div
      id="chat-turns-panel"
      ref={panelRef}
      className={styles.panel}
      role="dialog"
      aria-modal="true"
      aria-label={t("chatTurns.title")}
      tabIndex={-1}
    >
      <div className={styles.header}>
        <div className={styles.title}>{t("chatTurns.title")}</div>
        <button
          type="button"
          className={styles.close}
          onClick={onClose}
          title={t("chatTurns.close")}
          aria-label={t("chatTurns.close")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <line x1="5" y1="5" x2="19" y2="19" />
            <line x1="19" y1="5" x2="5" y2="19" />
          </svg>
        </button>
      </div>
      <div ref={bodyRef} className={styles.body}>
        {turnsBefore > 0 && (
          <button
            type="button"
            className={styles.earlier}
            data-turn-earlier=""
            onClick={() => {
              scrollContainer.current?.scrollTo({ top: 0, behavior: "smooth" });
              onClose();
            }}
          >
            {t("chatMinimap.earlierTurns", { count: turnsBefore })}
          </button>
        )}
        {allNodes.length === 0 ? (
          <div className={styles.empty}>{t("chatTurns.empty")}</div>
        ) : allNodes.map((node) => {
          const isActive = activeIndex === node.index;
          const hidden = isHiddenCustomMessage(node.targetTurn.userMessage);
          return (
            <div
              key={node.index}
              ref={isActive ? activeRowRef : undefined}
              className={styles.turn}
              data-turn-index={node.index}
              data-turn-active={isActive ? "" : undefined}
            >
              <button
                type="button"
                className={styles.turnButton}
                aria-current={isActive ? "location" : undefined}
                onClick={() => {
                  scrollToNode(node, "smooth");
                  onClose();
                }}
              >
                <span className={styles.number}>
                  <span aria-hidden="true">
                    {String(turnsBefore + node.index + 1).padStart(2, "0")}
                  </span>
                  {node.targetTurn.toolCount > 0 && (
                    <span
                      className={styles.toolBadge}
                      role="img"
                      title={t("chatMinimap.toolCalls", { count: node.targetTurn.toolCount })}
                      aria-label={t("chatMinimap.toolCalls", { count: node.targetTurn.toolCount })}
                    >
                      {node.targetTurn.toolCount > 99 ? "99+" : node.targetTurn.toolCount}
                    </span>
                  )}
                </span>
                <span className={styles.userText}>
                  {hidden
                    ? t("chatMinimap.extensionTurn", {
                      type: (node.targetTurn.userMessage as CustomMessage).customType,
                    })
                    : getUserPreview(node.targetTurn.userMessage)}
                </span>
              </button>
              {node.targetTurn.assistantPreviews.map((assistant, assistantIndex) => (
                <div
                  key={assistantIndex}
                  className={styles.assistant}
                  data-turn-assistant={`${node.index}-${assistantIndex}`}
                >
                  <button
                    type="button"
                    className={styles.assistantJump}
                    onClick={() => {
                      scrollToAssistant(node, assistantIndex);
                      onClose();
                    }}
                    aria-label={t("chatMinimap.locateAssistant")}
                    title={t("chatMinimap.locateAssistant")}
                  >
                    A
                  </button>
                  <AssistantOutline
                    touch
                    markdown={assistant.markdown}
                    onAnswerClick={() => {
                      scrollToAssistant(node, assistantIndex);
                      onClose();
                    }}
                    onHeadingClick={(headingIndex) => {
                      scrollToHeading(node, assistantIndex, headingIndex);
                      onClose();
                    }}
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>,
    portalTarget,
  );
});
