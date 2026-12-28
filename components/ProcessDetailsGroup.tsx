"use client";

import { Fragment, useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useFoldInPlace } from "@/hooks/useFoldInPlace";
import { processDetailsParts } from "@/lib/process-details";
import { formatTurnDuration } from "@/lib/turn-duration";
import type { CacheMissSummary } from "@/lib/transcript-notices";
import { cacheMissSummaryText, TRANSCRIPT_NOTICE_WARNING_COLOR } from "./TranscriptNotices";

interface Props {
  messageCount: number;
  toolCallCount: number;
  durationMs?: number;
  cost?: number;
  cacheMisses?: CacheMissSummary;
  defaultExpanded?: boolean;
  reveal?: boolean;
  running?: boolean;
  /** The going run's current step (Pi Roam's rolling run line), already translated. */
  status?: string;
  /** When the running turn began, for the elapsed time at the end of the panel line. */
  startedAt?: number;
  /** With this, a click opens the right panel's steps tab instead of expanding here. */
  onOpen?: () => void;
  /** True only while the visible Steps tab is showing this turn. */
  panelOpen?: boolean;
  children: ReactNode;
}

/** The elapsed time of a going run at the end of its line, ticking once a second (its own state). */
function RunElapsed({ startedAt }: { startedAt?: number }) {
  const { t } = useI18n();
  const [came] = useState(() => Date.now());
  const start = startedAt ?? came;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [start]);
  return (
    <span data-process-elapsed="" style={{ marginInlineStart: "auto", flexShrink: 0, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
      {t("chat.turnDuration", { time: formatTurnDuration(now - start) })}
    </span>
  );
}

/**
 * One turn's process details as a fold in the transcript: its header always shows
 * the counts; the rows open inline, or in the right panel's steps tab when `onOpen`
 * is given. A search hit (`reveal`) still opens them inline so its row can scroll in.
 *
 * The chevron points down for an inline fold, left for the visible Steps turn.
 * Only a live run has a clock on the right; finished turns use the normal summary.
 */
export function ProcessDetailsGroup({ messageCount, toolCallCount, durationMs, cost, cacheMisses, defaultExpanded = false, reveal = false, running = false, status, startedAt, onOpen, panelOpen = false, children }: Props) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const opensPanel = onOpen !== undefined && !reveal;
  const shown = (expanded || reveal) && !opensPanel;
  // Open, the header sticks to the top of the transcript, so a long turn folds from
  // wherever the reading is (#2113).
  const { ref: headerRef, holdPlace } = useFoldInPlace<HTMLDivElement>(shown);
  useLayoutEffect(() => {
    if (reveal) setExpanded(true);
  }, [reveal]);
  // Folded, the cost of the steps inside is added up here (#1768); open, each shows under its step.
  const folded = opensPanel || !shown;
  const live = opensPanel && running;
  const open = opensPanel ? panelOpen : shown;
  const parts = live
    ? [status ?? t("chat.stepWorking")]
    : processDetailsParts({ messageCount, toolCallCount, durationMs, cost: folded ? cost : undefined }, t);
  // Folded, the cache misses inside are added up here (#1265); open, each shows under its step.
  const cacheMissText = cacheMisses && folded && !live ? cacheMissSummaryText(t, cacheMisses) : undefined;
  const ariaLabel = [
    t("chat.processDetails"),
    ...parts,
    ...(cacheMissText ? [cacheMissText] : []),
  ].join(" · ");

  return (
    <div data-process-details="" style={{ marginBottom: 14 }}>
      <div
        ref={headerRef}
        data-process-header=""
        // A sticky box stops at its scroller's padding edge: the negative top undoes the
        // transcript's `pt-4`, so no strip of the steps shows above the stuck header.
        style={shown ? { position: "sticky", top: "calc(var(--spacing) * -4)", zIndex: 3, background: "var(--bg)" } : undefined}
      >
        <button
          type="button"
          className={opensPanel ? "process-line-panel" : undefined}
          aria-expanded={open}
          aria-busy={live || undefined}
          aria-label={ariaLabel}
          onClick={() => {
            if (onOpen && !reveal) {
              onOpen();
              return;
            }
            if (expanded) holdPlace();
            setExpanded((v) => !v);
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            width: opensPanel ? "100%" : "auto",
            maxWidth: "100%",
            minHeight: opensPanel ? 32 : 24,
            padding: "2px 0",
            border: "none",
            background: "transparent",
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: 12,
            textAlign: "left",
          }}
          title={open ? t("chat.collapseProcess") : opensPanel ? t("chat.openProcessInPanel") : t("chat.expandProcess")}
        >
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: opensPanel && panelOpen ? "rotate(180deg)" : shown ? "rotate(90deg)" : "none", transition: "transform 0.15s" }}>
            <polyline points="4 2.5 7.5 6 4 9.5" />
          </svg>
          {live && (
            <span data-process-working="" aria-hidden="true" className="animate-[pulse_1.5s_infinite] motion-reduce:animate-none" style={{ flexShrink: 0, width: 6, height: 6, borderRadius: 999, background: "var(--accent)" }} />
          )}
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {/* Each part keeps its own direction: in Arabic a count would otherwise land beside the cost. */}
            {parts.map((part, index) => <Fragment key={index}>{index > 0 && " · "}<bdi>{part}</bdi></Fragment>)}
            {cacheMissText && <span style={{ color: TRANSCRIPT_NOTICE_WARNING_COLOR }}>{` · ${cacheMissText}`}</span>}
          </span>
          {live && <RunElapsed startedAt={startedAt} />}
        </button>
      </div>
      {shown && (
        // A code fence's header, or an open card's, stops under this group's, 24px tall.
        <div style={{ marginTop: 8, "--stuck-top": "calc(24px - var(--spacing) * 4)", "--card-stuck-top": "calc(24px - var(--spacing) * 4)" } as CSSProperties}>
          {children}
        </div>
      )}
    </div>
  );
}
