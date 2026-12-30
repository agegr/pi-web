"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AgentMessage } from "@/lib/types";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import { useTurnNavigation } from "@/hooks/useTurnNavigation";
import { focusModalPanel, listenForStackedDialogEscape } from "@/lib/stacked-dialog";
import { ChatMinimapTurnsList } from "./ChatMinimap";
import styles from "./MobileMinimap.module.css";

interface Props {
  open: boolean;
  onClose: () => void;
  messages: AgentMessage[];
  /** The reply being streamed, read when the turns are measured. */
  getStreamingMessage: () => Partial<AgentMessage> | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  jumpTo: (top: number, behavior: ScrollBehavior) => void;
  /** Each message's React key, index for index with `messages`, and the rows on screen by it. */
  messageKeys: readonly string[];
  rowElements: ReadonlyMap<string, HTMLDivElement>;
  /** Turns of the branch the server has not sent yet: numbers continue from it (#791). */
  turnsBefore: number;
  turnAnchors: readonly boolean[];
  messageLabels?: readonly (readonly string[] | undefined)[];
}

/**
 * A phone's full-screen minimap. The desktop minimap is a hover/drag rail;
 * a finger gets the same preview list in a screen-sized panel.
 */
export const MobileMinimap = memo(function MobileMinimap({
  open,
  onClose,
  messages,
  getStreamingMessage,
  scrollContainer,
  jumpTo,
  messageKeys,
  rowElements,
  turnsBefore,
  turnAnchors,
  messageLabels,
}: Props) {
  const { t } = useI18n();
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const {
    allNodes,
    activeIndex,
    scrollToNode,
    scrollToAssistant,
    scrollToHeading,
  } = useTurnNavigation({
    messages,
    turnAnchors,
    messageKeys,
    rowElements,
    scrollContainer,
    jumpTo,
    getStreamingMessage,
    active: open,
    messageLabels,
  });

  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  useEffect(() => {
    if (!open) return;
    return listenForStackedDialogEscape(document, onClose);
  }, [open, onClose]);
  useBackToClose(open, onClose);

  // Focus the panel and give focus back to the top-bar trigger when it closes.
  useLayoutEffect(() => {
    if (!open) return;
    return focusModalPanel(document, panelRef.current, { restoreTextEntry: false });
  }, [open, portalTarget]);

  // Start at the turn the reader is on, like the hover preview's auto-centering.
  useLayoutEffect(() => {
    if (!open || activeIndex === null) return;
    const body = bodyRef.current;
    const item = body?.querySelector<HTMLElement>(`[data-turn-index="${activeIndex}"]`);
    if (!body || !item) return;
    const targetTop = item.offsetTop - (body.clientHeight - item.offsetHeight) / 2;
    body.scrollTop = Math.max(0, targetTop);
  }, [open, activeIndex, allNodes.length, portalTarget]);

  if (!open || !portalTarget) return null;

  return createPortal(
    <div
      id="chat-minimap-panel"
      ref={panelRef}
      className={styles.panel}
      role="dialog"
      aria-modal="true"
      aria-label={t("chatMinimap.title")}
      tabIndex={-1}
    >
      <div className={styles.header}>
        <div className={styles.title}>{t("chatMinimap.title")}</div>
        <button
          type="button"
          className={styles.close}
          onClick={onClose}
          title={t("chatMinimap.close")}
          aria-label={t("chatMinimap.close")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <line x1="5" y1="5" x2="19" y2="19" />
            <line x1="19" y1="5" x2="5" y2="19" />
          </svg>
        </button>
      </div>
      <div ref={bodyRef} className={styles.body}>
        <ChatMinimapTurnsList
          touch
          nodes={allNodes}
          turnsBefore={turnsBefore}
          activeIndex={activeIndex}
          emptyLabel={t("chatMinimap.empty")}
          onEarlier={() => {
            jumpTo(0, "smooth");
            onClose();
          }}
          onSelectTurn={(node) => {
            scrollToNode(node, "smooth");
            onClose();
          }}
          onSelectAssistant={(node, assistantIndex) => {
            scrollToAssistant(node, assistantIndex);
            onClose();
          }}
          onSelectHeading={(node, assistantIndex, headingIndex) => {
            scrollToHeading(node, assistantIndex, headingIndex);
            onClose();
          }}
        />
      </div>
    </div>,
    portalTarget,
  );
});
