"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { selectStreamingMessage, useStreamingSelector } from "@/hooks/useStreamingSelector";
import { CHAT_SCROLL_REATTACH_TOLERANCE, CHAT_SCROLL_TAIL_TOLERANCE, getLiveFollowAttached, shouldShowScrollToLatest } from "@/lib/chat-lazy-load";
import { processDetailsParts } from "@/lib/process-details";
import { streamRateKey } from "@/lib/stream-token-rate";
import type { StreamingStore } from "@/lib/streaming-message";
import { EMPTY_STEPS_SNAPSHOT, type ProcessStepTurn, type StepsFeed } from "@/lib/steps-feed";
import { MessageView } from "./MessageView";
import { ChevronIcon } from "./SidebarIcons";
import { SidebarMenu } from "./SidebarMenu";
import { cacheMissSummaryText, TRANSCRIPT_NOTICE_WARNING_COLOR } from "./TranscriptNotices";

interface Props {
  feed: StepsFeed;
  selectedTurnId: string | null;
  onSelectTurn: (turnId: string) => void;
}

const getServerSnapshot = () => EMPTY_STEPS_SNAPSHOT;

/**
 * A turn's process details in the right panel: its thoughts, tool calls and
 * intermediate text on the same cards the transcript draws, live while it runs.
 */
export function ProcessStepsPane({ feed, selectedTurnId, onSelectTurn }: Props) {
  const snapshot = useSyncExternalStore(feed.subscribe, feed.getSnapshot, getServerSnapshot);
  const turns = snapshot.turns;
  const selected = turns.some((turn) => turn.id === selectedTurnId);
  // A live turn's id changes to its entry id when the run settles; keep the selection on the turn
  // the pane fell back to (the newest), so the chat's line stays selected too.
  useEffect(() => {
    if (!selected && turns.length > 0) onSelectTurn(turns[turns.length - 1].id);
  }, [selected, turns, onSelectTurn]);
  return <ProcessStepsPaneView turns={turns} selectedTurnId={selectedTurnId} onSelectTurn={onSelectTurn} />;
}

/** While a reply streams, Steps shows its thoughts and, once a tool call starts,
 * every block of that process reply (including its text); a reply without a tool
 * call stays in the chat as the answer. At message_end the committed rows replace it. */
function LiveProcess({ store, waiting }: { store: StreamingStore; waiting: string | null }) {
  const message = useStreamingSelector(store, selectStreamingMessage);
  if (!message) return waiting;
  const blocks = message.content ?? [];
  const processReply = blocks.some((block) => block.type === "toolCall");
  const content = processReply
    ? blocks
    : blocks.filter((block) => block.type === "thinking" && block.thinking.trim().length > 0);
  if (content.length === 0) {
    return blocks.some((block) => block.type === "text" && block.text.trim().length > 0) ? null : waiting;
  }
  return <MessageView key={streamRateKey(message)} message={{ ...message, content }} isStreaming />;
}

/** Follow the live turn while the reader stays at the tail. Scrolling up detaches the
 * follow so reading older steps stays put; returning to the tail (or pressing the
 * scroll-to-latest button) attaches it again. The button appears away from the tail. */
function useFollowSteps(index: number, running: boolean, count: number) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const previous = useRef<number | null>(null);
  const attachedRef = useRef(true);
  const previousTopRef = useRef(0);
  const runningRef = useRef(running);
  runningRef.current = running;
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const follow = useCallback((box: HTMLDivElement) => {
    box.scrollTop = box.scrollHeight;
    previousTopRef.current = box.scrollTop;
  }, []);

  const onScroll = useCallback(() => {
    const box = scrollRef.current;
    if (!box) return;
    const { scrollTop, clientHeight, scrollHeight } = box;
    const wasAttached = attachedRef.current;
    const attached = getLiveFollowAttached(
      wasAttached,
      previousTopRef.current,
      scrollTop,
      clientHeight,
      scrollHeight,
      runningRef.current ? CHAT_SCROLL_REATTACH_TOLERANCE : CHAT_SCROLL_TAIL_TOLERANCE,
    );
    attachedRef.current = attached;
    previousTopRef.current = scrollTop;
    const show = shouldShowScrollToLatest(scrollTop, clientHeight, scrollHeight);
    setShowScrollToBottom((previousShow) => (previousShow === show ? previousShow : show));
    if (!wasAttached && attached && runningRef.current) follow(box);
  }, [follow]);

  const scrollToLatest = useCallback(() => {
    const box = scrollRef.current;
    if (!box) return;
    // Same as the chat's button: attach the follow before the smooth scroll starts,
    // so output arriving during the animation still lands at the bottom.
    attachedRef.current = true;
    box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
    previousTopRef.current = box.scrollTop;
  }, []);

  // The scroll element is keyed by the turn, so this also resets the follow when switching turns.
  useLayoutEffect(() => {
    const box = scrollRef.current;
    const content = contentRef.current;
    if (!box || !content) return;
    attachedRef.current = true;
    previousTopRef.current = box.scrollTop;
    const updateButton = () => {
      const show = shouldShowScrollToLatest(box.scrollTop, box.clientHeight, box.scrollHeight);
      setShowScrollToBottom((previousShow) => (previousShow === show ? previousShow : show));
    };
    updateButton();
    box.addEventListener("scroll", onScroll, { passive: true });
    if (typeof ResizeObserver === "undefined") {
      return () => box.removeEventListener("scroll", onScroll);
    }
    const observer = new ResizeObserver(() => {
      if (runningRef.current && attachedRef.current) follow(box);
      updateButton();
    });
    observer.observe(content);
    observer.observe(box);
    return () => {
      box.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [index, onScroll, follow]);

  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    const settled = previous.current === index && !running;
    previous.current = running ? index : null;
    if (attachedRef.current && (running || settled)) follow(box);
  }, [index, running, count, follow]);

  return { scrollRef, contentRef, showScrollToBottom, scrollToLatest };
}

function StepsTurnPicker({ turns, index, label, onSelectTurn }: {
  turns: readonly ProcessStepTurn[];
  index: number;
  label: (position: number) => string;
  onSelectTurn: (turnId: string) => void;
}) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  const [menu, setMenu] = useState<{ opener: HTMLButtonElement; rect: DOMRect } | null>(null);
  const title = t("chat.stepsTurnSelect");
  const current = label(index);
  return (
    <>
      <button
        type="button"
        aria-haspopup={mobile ? "dialog" : "menu"}
        aria-expanded={menu !== null}
        aria-label={title + ": " + current}
        title={current}
        onClick={({ currentTarget }) => setMenu(menu ? null : { opener: currentTarget, rect: currentTarget.getBoundingClientRect() })}
        style={{
          display: "flex", alignItems: "center", gap: 6, minWidth: 0, maxWidth: "100%",
          padding: "4px 8px", border: "1px solid var(--border)", borderRadius: 6,
          background: "var(--bg-panel)", color: "var(--text)", fontSize: 12, cursor: "pointer",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{current}</span>
        <span style={{ display: "flex", flexShrink: 0, transform: "rotate(90deg)" }}><ChevronIcon size={14} /></span>
      </button>
      {menu && (
        <SidebarMenu
          open
          anchor={{ kind: "rect", rect: menu.rect, align: "start" }}
          sheet={mobile}
          ariaLabel={title}
          title={title}
          width={Math.max(240, Math.min(menu.rect.width, 440))}
          cancelLabel={t("chat.cancel")}
          returnFocusTo={menu.opener}
          onClose={() => setMenu(null)}
          items={turns.map((item, position) => ({
            type: "item", id: item.id, label: label(position), title: label(position),
            checked: position === index, onSelect: () => onSelectTurn(item.id),
          }))}
        />
      )}
    </>
  );
}

export function ProcessStepsPaneView({ turns, selectedTurnId, onSelectTurn }: {
  turns: readonly ProcessStepTurn[];
  selectedTurnId: string | null;
  onSelectTurn: (turnId: string) => void;
}) {
  const { t } = useI18n();
  const selectedIndex = turns.findIndex((turn) => turn.id === selectedTurnId);
  // A live turn's id changes when the run settles and its entry id arrives: fall back to the newest.
  const index = selectedIndex >= 0 ? selectedIndex : turns.length - 1;
  const turn: ProcessStepTurn | undefined = index >= 0 ? turns[index] : undefined;
  const { scrollRef, contentRef, showScrollToBottom, scrollToLatest } = useFollowSteps(index, Boolean(turn?.running), turn?.messageCount ?? 0);
  if (!turn) {
    return (
      <div data-steps-pane="" style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, color: "var(--text-muted)", fontSize: 12 }}>
        {t("chat.stepsEmpty")}
      </div>
    );
  }
  const waiting = turn.running && turn.messageCount === 0 ? t("chat.stepsWaiting") : null;
  const parts = processDetailsParts({
    messageCount: turn.messageCount,
    toolCallCount: turn.toolCallCount,
    durationMs: turn.durationMs,
    cost: turn.cost,
    cacheMisses: turn.cacheMisses,
  }, t);
  const cacheMissText = turn.cacheMisses ? cacheMissSummaryText(t, turn.cacheMisses) : undefined;
  const turnLabel = (position: number) => turns[position].label
    ? `${t("chat.stepsTurn", { n: position + 1 })} · ${turns[position].label}`
    : t("chat.stepsTurn", { n: position + 1 });

  return (
    <div data-steps-pane="" style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column", position: "relative" }}>
      <div data-steps-header="" style={{ flexShrink: 0, display: "flex", flexDirection: "column", gap: 4, padding: "8px 12px", borderBottom: "1px solid var(--border)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          {turn.running && (
            <span
              aria-hidden="true"
              className="animate-[pulse_1.5s_infinite] motion-reduce:animate-none"
              style={{ flexShrink: 0, width: 6, height: 6, borderRadius: 999, background: "var(--accent)" }}
            />
          )}
          {turns.length > 1 ? (
            <StepsTurnPicker turns={turns} index={index} label={turnLabel} onSelectTurn={onSelectTurn} />
          ) : (
            <span
              title={turn.label || undefined}
              style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12, fontWeight: 600, color: "var(--text)" }}
            >
              {turnLabel(index)}
            </span>
          )}
        </div>
        {!waiting && <span style={{ minWidth: 0, overflowWrap: "anywhere", fontSize: 12, color: "var(--text-muted)" }}>
          {parts.map((part, position) => (
            <Fragment key={position}>{position > 0 && " · "}<bdi>{part}</bdi></Fragment>
          ))}
          {cacheMissText && <span style={{ color: TRANSCRIPT_NOTICE_WARNING_COLOR }}>{` · ${cacheMissText}`}</span>}
        </span>}
      </div>
      {/* Keyed by the turn's place, not its id: a live turn keeps its position and scroll when its entry id arrives. */}
      <div key={index} ref={scrollRef} data-steps-content="" style={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: "auto", padding: 12 }}>
        {/* The scroll box's 12px padding would leave a strip above a sticky card header;
            the negative tops undo it so the header sticks flush at the top edge. */}
        <div ref={contentRef} className="steps-transcript" style={{ width: "100%", minWidth: 0, maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto", "--stuck-top": "-12px", "--card-stuck-top": "-12px" } as CSSProperties}>
          {turn.content}
          {turn.streamingStore ? <LiveProcess store={turn.streamingStore} waiting={waiting} /> : waiting}
        </div>
      </div>
      <div style={{ position: "absolute", bottom: 12, left: 0, right: 0, display: "flex", justifyContent: "center", pointerEvents: "none", zIndex: 4 }}>
        <button
          type="button"
          className={`chat-scroll-to-bottom${showScrollToBottom ? " is-visible" : ""}`}
          title={t("chat.scrollToLatest")}
          aria-label={t("chat.scrollToLatest")}
          onClick={scrollToLatest}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 5v14M5 12l7 7 7-7" />
          </svg>
        </button>
      </div>
    </div>
  );
}
