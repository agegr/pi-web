"use client";

import { Fragment, memo, useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { EntryLabelMark } from "@/components/EntryLabel";
import { haveSameRelevantToolEntries, MessageView, type OpenSubagent } from "@/components/MessageView";
import { cacheMissSummaryText, TRANSCRIPT_NOTICE_WARNING_COLOR, TranscriptNoticeLines } from "@/components/TranscriptNotices";
import { useFoldInPlace } from "@/hooks/useFoldInPlace";
import { useI18n } from "@/hooks/useI18n";
import type { FileLinkTarget } from "@/lib/file-links";
import type { Translate } from "@/lib/i18n/types";
import {
  collapsesProcessDetails,
  countToolCallBlocks,
  getAssistantErrorMessage,
  getDisplayableAssistantBlocks,
  hasAssistantAnswer,
  hasTurnRef,
  isHiddenCustomMessage,
  isHiddenMessage,
  splitFinalAssistantBlocks,
  sumCost,
} from "@/lib/message-display";
import { TRANSCRIPT_STEPS_CLASS } from "@/lib/chat-lazy-load";
import { SIDE_BOUNDARY_MESSAGE_TYPE } from "@/lib/session-family";
import type { ToolClocks } from "@/lib/tool-clock";
import { getTranscriptNotices, summarizeCacheMisses, type CacheMissSummary } from "@/lib/transcript-notices";
import { createTranscriptKeys, transcriptPieces, transcriptTurns, type TranscriptKeys, type TranscriptTurn } from "@/lib/transcript-segments";
import { formatTurnDuration, getTurnDurationMs } from "@/lib/turn-duration";
import { getFinalAnswerViews, keepWrittenFiles, type FinalAnswerViews } from "@/lib/turn-views";
import { extractTurnWrittenFiles, type WrittenFile } from "@/lib/turn-written-files";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, ToolResultMessage, UserMessage } from "@/lib/types";

function hasFinalAssistantAnswer(message: AgentMessage): boolean {
  if (message.role !== "assistant") return false;
  return splitFinalAssistantBlocks(message as AssistantMessage).answerBlocks.some((block) => (
    block.type === "image" || (block.type === "text" && block.text.trim().length > 0)
  ));
}

function findFinalAssistantIndex(messages: readonly AgentMessage[], userIdx: number, endIdx: number): number {
  for (let candidateIdx = endIdx - 1; candidateIdx > userIdx; candidateIdx--) {
    if (hasFinalAssistantAnswer(messages[candidateIdx])) return candidateIdx;
  }
  for (let candidateIdx = endIdx - 1; candidateIdx > userIdx; candidateIdx--) {
    if (messages[candidateIdx]?.role === "assistant") return candidateIdx;
  }
  return -1;
}

function ProcessDetailsGroup({ messageCount, toolCallCount, durationMs, cost, cacheMisses, defaultExpanded = false, reveal = false, children, t }: { messageCount: number; toolCallCount: number; durationMs?: number; cost?: number; cacheMisses?: CacheMissSummary; defaultExpanded?: boolean; reveal?: boolean; children: ReactNode; t: Translate }) {
  // A later turn can change the default, never a choice the reader made.
  const [manual, setManual] = useState<boolean>();
  const expanded = manual ?? defaultExpanded;
  // Open, the header sticks to the top of the transcript, so a long turn folds from
  // wherever the reading is (#2113).
  const { ref: headerRef, holdPlace } = useFoldInPlace<HTMLDivElement>(expanded);
  useLayoutEffect(() => {
    if (reveal) setManual(true);
  }, [reveal]);
  // The chevron already says this folds; the words stay in the accessible name.
  const parts = [`${messageCount} ${t(messageCount === 1 ? "chat.message" : "chat.messages")}`];
  if (toolCallCount > 0) parts.push(`${toolCallCount} ${t(toolCallCount === 1 ? "chat.toolCall" : "chat.toolCalls")}`);
  if (durationMs !== undefined) parts.push(t("chat.turnDuration", { time: formatTurnDuration(durationMs) }));
  // Folded, the turn's cost is added up here (#1768), the answer's too, as the time is the
  // whole turn's (#2454). Open, each step shows its own.
  if (cost !== undefined && !(expanded || reveal)) parts.push(`$${cost.toFixed(4)}`);
  // Folded, the cache misses inside are added up here (#1265); open, each shows under its step.
  const cacheMissText = cacheMisses && !(expanded || reveal) ? cacheMissSummaryText(t, cacheMisses) : undefined;

  return (
    <div data-process-details="" style={{ marginBottom: 14 }}>
      <div
        ref={headerRef}
        data-process-header=""
        // A sticky box stops at its scroller's padding edge: the negative top undoes the
        // transcript's `pt-4`, so no strip of the steps shows above the stuck header.
        style={expanded || reveal ? { position: "sticky", top: "calc(var(--spacing) * -4)", zIndex: 3, background: "var(--bg)" } : undefined}
      >
        <button
          type="button"
          aria-expanded={expanded || reveal}
          aria-label={[t("chat.processDetails"), ...parts, ...(cacheMissText ? [cacheMissText] : [])].join(" · ")}
          onClick={() => {
            if (expanded) holdPlace();
            setManual(!expanded);
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            width: "auto",
            maxWidth: "100%",
            minHeight: 24,
            padding: "2px 0",
            border: "none",
            background: "transparent",
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: 12,
            textAlign: "left",
          }}
          title={expanded ? t("chat.collapseProcess") : t("chat.expandProcess")}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: expanded ? "rotate(90deg)" : "none", transition: "transform 0.15s" }}>
            <polyline points="4 2.5 7.5 6 4 9.5" />
          </svg>
          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {/* Each part keeps its own direction: in Arabic a count would otherwise land beside the cost. */}
            {parts.map((part, index) => <Fragment key={index}>{index > 0 && " · "}<bdi>{part}</bdi></Fragment>)}
            {cacheMissText && <span style={{ color: TRANSCRIPT_NOTICE_WARNING_COLOR }}>{` · ${cacheMissText}`}</span>}
          </span>
        </button>
      </div>
      {(expanded || reveal) && (
        // A code fence's header, or an open card's, stops under this group's, 24px tall.
        <div style={{ marginTop: 8, "--stuck-top": "calc(24px - var(--spacing) * 4)", "--card-stuck-top": "calc(24px - var(--spacing) * 4)" } as CSSProperties}>
          {children}
        </div>
      )}
    </div>
  );
}

function SideChatDivider({ hasInherited, expanded, onToggle }: {
  hasInherited: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  return (
    // Bottom margin only: the row above keeps its own gap (useSkipOffscreenRows).
    <div role="separator" className="mb-4 flex items-center gap-3 text-xs" style={{ color: "var(--text-dim)" }}>
      <span className="h-px flex-1" style={{ background: "var(--border)" }} />
      {hasInherited ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-2 py-0.5 text-xs transition-colors hover:border-[var(--border)] hover:text-[var(--text)]"
          style={{ color: "var(--text-dim)", background: "transparent" }}
        >
          <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          <span>{expanded ? t("sideChat.hideInherited") : t("sideChat.showInherited")}</span>
        </button>
      ) : (
        <span>{t("sideChat.divider")}</span>
      )}
      <span className="h-px flex-1" style={{ background: "var(--border)" }} />
    </div>
  );
}

/** What every row takes from the chat. One object, kept while nothing in it changes: a new one renders every turn. */
export interface TranscriptContext {
  modelNames: Record<string, string>;
  cwd?: string;
  sessionId?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  onOpenSubagent?: OpenSubagent;
  onFork?: (entryId: string, message: UserMessage) => void;
  forkingEntryId: string | null;
  /** Entry ids of user messages sent during the run, for their "New session" only (#1746). */
  liveUserEntryIds: ReadonlyMap<AgentMessage, string>;
  onEditContent?: (message: UserMessage, entryId: string) => void;
  onCancelEdit?: () => void;
  editEntryId: string | null;
  /** The search hit being scrolled to, and its block. */
  searchEntryId?: string;
  searchBlock?: AssistantContentBlock;
  /** The side chat's divider: whether history was inherited, whether it is shown, and its toggle. */
  sideHasInherited: boolean;
  sideExpanded: boolean;
  onToggleSide: () => void;
  /** The rows of prompts, replies and process groups by message key, for the minimap and the prompt anchor. */
  rowElements: Map<string, HTMLDivElement>;
}

/** Compacting to recover a reply cut at the context limit, or sending a failed turn's prompt again: only the last turn's answer offers them. */
export interface TranscriptRecovery {
  /** Absent while the session is busy or a history edit is pending. */
  onRetry?: () => void;
  onCompact: () => void;
  isCompacting: boolean;
  compactError: string | null;
}

interface TranscriptData {
  messages: readonly AgentMessage[];
  entryIds: readonly string[];
  messageKeys: readonly string[];
  /** pi's entry labels, index for index with `messages`. */
  labels?: readonly (readonly string[] | undefined)[];
  toolResults: Map<string, ToolResultMessage>;
  toolClocks: ToolClocks;
}

/** A stretch of the transcript: a turn, or a group of a running turn's steps. */
interface RowsProps extends TranscriptData {
  context: TranscriptContext;
  start: number;
  end: number;
  /** The stretch starts at its turn's anchor. */
  anchored: boolean;
  /** A reply of the same turn follows the stretch, so its last one is not where the turn's time goes. */
  replied: boolean;
  /** A reply is being streamed right under the stretch: that bubble has the live time. */
  streamingBelow: boolean;
}

/**
 * Whether a stretch renders the same: the same messages, ids, keys, labels and tool state in the
 * same order. Its place in the lists is no part of it, since older pages land above. Comparing
 * costs a few pointer reads a message; rendering the row costs a thousand times that.
 */
function sameRows(prev: RowsProps, next: RowsProps): boolean {
  const count = next.end - next.start;
  if (
    prev.context !== next.context
    || prev.anchored !== next.anchored
    || prev.replied !== next.replied
    || prev.streamingBelow !== next.streamingBelow
    || prev.end - prev.start !== count
    || timestampBefore(prev, prev.start) !== timestampBefore(next, next.start)
  ) return false;
  for (let i = 0; i < count; i++) {
    const before = prev.start + i;
    const after = next.start + i;
    const message = next.messages[after];
    if (
      prev.messages[before] !== message
      || prev.entryIds[before] !== next.entryIds[after]
      || prev.messageKeys[before] !== next.messageKeys[after]
      || !sameLabels(prev.labels?.[before], next.labels?.[after])
      || !haveSameRelevantToolEntries(message, prev.toolResults, next.toolResults)
      || !haveSameRelevantToolEntries(message, prev.toolClocks, next.toolClocks)
    ) return false;
  }
  return true;
}

/** labelsByMessage() makes new lists on every call. */
function sameLabels(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.length === b.length && a.every((label, index) => label === b[index]));
}

function timestampBefore({ messages }: Pick<TranscriptData, "messages">, index: number): number | undefined {
  return index > 0 ? (messages[index - 1] as AgentMessage & { timestamp?: number }).timestamp : undefined;
}

/** Keeps the row of a message in `rowElements` while it is mounted. */
function rowRef(context: TranscriptContext, messageKey: string) {
  return (element: HTMLDivElement | null) => {
    if (!element) return;
    context.rowElements.set(messageKey, element);
    return () => {
      // A turn's process group and its answer can be one message: the later row keeps the key.
      if (context.rowElements.get(messageKey) === element) context.rowElements.delete(messageKey);
    };
  };
}

interface RowOptions {
  attachRef?: boolean;
  keyPrefix?: string;
  messageOverride?: AgentMessage;
  showTimestamp?: boolean;
  writtenFiles?: WrittenFile[];
  recovery?: TranscriptRecovery;
  onRetry?: () => void;
  turnDurationMs?: number;
  withNotices?: boolean;
  withLabels?: boolean;
}

const ownResults = new WeakMap<AgentMessage, Map<string, ToolResultMessage>>();

/**
 * The results of a reply's own calls, the same Map while they are the same. A memo'd reply keeps
 * the props of its last render: with the transcript's whole Map, new on every result, a run of n
 * steps held n Maps of up to n results (~130 MB at 2,500 steps).
 */
export function ownToolResults(message: AgentMessage, all: Map<string, ToolResultMessage>): Map<string, ToolResultMessage> | undefined {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
  const own = new Map<string, ToolResultMessage>();
  for (const block of message.content) {
    const result = block.type === "toolCall" ? all.get(block.toolCallId) : undefined;
    if (result) own.set(result.toolCallId, result);
  }
  const held = ownResults.get(message);
  if (held?.size === own.size && [...own].every(([callId, result]) => held.get(callId) === result)) return held;
  ownResults.set(message, own);
  return own;
}

function renderRow(rows: RowsProps, idx: number, options: RowOptions = {}): ReactNode {
  const { context, messages, entryIds, labels: messageLabels } = rows;
  const msg = options.messageOverride ?? messages[idx];
  if (msg.role === "custom" && msg.customType === SIDE_BOUNDARY_MESSAGE_TYPE) {
    return (
      <SideChatDivider
        key="side-chat-divider"
        hasInherited={context.sideHasInherited}
        expanded={context.sideExpanded}
        onToggle={context.onToggleSide}
      />
    );
  }
  if (isHiddenMessage(msg)) return null;
  // pi's notices.* (#1265): read from the stored message, not a turn view's copy.
  const notices = options.withNotices === false ? [] : getTranscriptNotices(messages[idx]);
  const keyPrefix = options.keyPrefix ?? "message";
  // Not the entry id alone: a message sent or streamed in this run
  // gets its id only when the file is read again (#1184).
  const messageKey = rows.messageKeys[idx];
  const entryId = entryIds[idx];
  // The turn's time goes under its last reply.
  let showTimestamp = msg.role === "assistant" && !rows.replied;
  for (let later = idx + 1; showTimestamp && later < rows.end; later++) {
    if (messages[later].role === "assistant") showTimestamp = false;
  }
  if (rows.streamingBelow && idx === rows.end - 1) showTimestamp = false;
  if (options.showTimestamp !== undefined) showTimestamp = options.showTimestamp;
  // Only a user message forks and edits: a run's start and end change these, and must not render every reply.
  const isUser = msg.role === "user";
  // A prompt sent during the run: its entry id, for New session only (#1746).
  const liveEntryId = isUser && entryId === undefined ? context.liveUserEntryIds.get(messages[idx]) : undefined;
  const view = (
    <MessageView
      key={`${keyPrefix}-view-${messageKey}`}
      message={msg}
      toolResults={ownToolResults(msg, rows.toolResults)}
      toolClocks={rows.toolClocks}
      modelNames={context.modelNames}
      cwd={context.cwd}
      onOpenFile={context.onOpenFile}
      onOpenSubagent={context.onOpenSubagent}
      entryId={entryId}
      searchBlock={entryId === context.searchEntryId ? context.searchBlock : undefined}
      onFork={isUser ? context.onFork : undefined}
      forkEntryId={liveEntryId}
      forking={isUser && context.forkingEntryId === (entryId ?? liveEntryId)}
      onEditContent={isUser ? context.onEditContent : undefined}
      onCancelEdit={isUser ? context.onCancelEdit : undefined}
      isEditing={isUser && context.editEntryId === entryId}
      showTimestamp={showTimestamp}
      prevTimestamp={timestampBefore(rows, idx)}
      sessionId={context.sessionId}
      writtenFiles={options.writtenFiles}
      turnDurationMs={options.turnDurationMs}
      onRetry={options.onRetry}
      onCompact={options.recovery?.onCompact}
      isCompacting={options.recovery?.isCompacting}
      compactError={options.recovery?.compactError}
    />
  );
  const noticeLines = notices.length > 0 ? <TranscriptNoticeLines key={`${keyPrefix}-notices-${messageKey}`} notices={notices} /> : null;
  const labels = options.withLabels === false ? undefined : messageLabels?.[idx];
  const labelMark = labels ? <EntryLabelMark key={`${keyPrefix}-labels-${messageKey}`} labels={labels} align={isUser ? "end" : "start"} /> : null;
  // One shape with or without notices, so lines arriving on a reload do not remount the view.
  if (!hasTurnRef(msg, rows.anchored && idx === rows.start)) return <Fragment key={`${keyPrefix}-${messageKey}`}>{labelMark}{view}{noticeLines}</Fragment>;
  return (
    <div key={`${keyPrefix}-${messageKey}`} data-entry-id={entryId} ref={options.attachRef === false ? undefined : rowRef(context, messageKey)}>
      {labelMark}
      {view}
      {noticeLines}
    </div>
  );
}

/**
 * A group of a running turn's steps. It is one row of the transcript: a run of a thousand steps
 * gives the page a few dozen rows to reconcile and to watch for scrolling, not a thousand.
 */
const StepRows = memo(function StepRows(props: RowsProps) {
  const rows: ReactNode[] = [];
  for (let idx = props.start; idx < props.end; idx++) rows.push(renderRow(props, idx));
  return <div className={TRANSCRIPT_STEPS_CLASS}>{rows}</div>;
}, sameRows);

type TurnDisplay = "flat" | "normal" | "fold";

interface TurnProps extends RowsProps {
  display: TurnDisplay;
  /** The transcript's last turn: what its cut-off answer offers. */
  recovery?: TranscriptRecovery;
  known: TranscriptKeys;
}

/** One component for a running turn and a finished one, so the prompt and the answer stay mounted as the run ends. */
const TurnRows = memo(function TurnRows(props: TurnProps) {
  const { display, known, recovery, ...rows } = props;
  const { t } = useI18n();
  // The copies a finished turn passes MessageView (see getFinalAnswerViews).
  const [views] = useState(() => new WeakMap<AssistantMessage, FinalAnswerViews>());
  const finalIdx = display === "flat" ? -1 : findFinalAssistantIndex(rows.messages, rows.anchored ? rows.start : rows.start - 1, rows.end);
  if (finalIdx >= 0) return <>{renderFinishedTurn(rows, finalIdx, views, recovery, display === "fold", t)}</>;

  const pieces = transcriptPieces(rows.messages, rows.messageKeys, rows.start, rows.end, known);
  // From the end up: whether a reply of this turn follows each piece.
  let replied = rows.replied;
  const rendered = pieces.reduceRight<ReactNode[]>((after, piece) => {
    if (piece.group === null) after.push(renderRow(rows, piece.start));
    else {
      after.push(
        <StepRows
          key={`steps-${piece.group}`}
          {...rows}
          start={piece.start}
          end={piece.end}
          anchored={false}
          replied={replied}
          streamingBelow={rows.streamingBelow && piece.end === rows.end}
        />,
      );
    }
    for (let idx = piece.start; !replied && idx < piece.end; idx++) replied = rows.messages[idx].role === "assistant";
    return after;
  }, []);
  return <>{rendered.reverse()}</>;
}, (prev, next) => prev.display === next.display && prev.recovery === next.recovery && prev.known === next.known && sameRows(prev, next));

/** A finished turn: its prompt, its steps folded away, its answer, and what came after. */
function renderFinishedTurn(
  rows: RowsProps,
  finalAssistantIdx: number,
  views: WeakMap<AssistantMessage, FinalAnswerViews>,
  recovery: TranscriptRecovery | undefined,
  foldEarlier: boolean,
  t: Translate,
): ReactNode[] {
  const { context, messages, entryIds, messageKeys, labels: messageLabels, toolResults, start, end } = rows;
  const firstStepIdx = rows.anchored ? start + 1 : start;
  const rendered: ReactNode[] = [];
  if (rows.anchored) rendered.push(renderRow(rows, start));

  // A leading segment without its anchor has no start time, and neither has the bubble a
  // send shows at once: it carries the browser's clock, not pi's, until the reload after
  // the run brings the session file's entry (the only kind with an entry id).
  const turnDurationMs = rows.anchored && entryIds[start] ? getTurnDurationMs(messages, start, end) : undefined;

  const finalViews = getFinalAnswerViews(views, messages[finalAssistantIdx] as AssistantMessage);
  const finalAnswerMessage = finalViews.answer;

  const processViews: ReactNode[] = [];
  // processViews also holds the notice lines of steps that show nothing else.
  let processMessageCount = 0;
  let processToolCount = 0;
  let processKey: string | undefined;
  let revealProcess = false;
  // The steps' labels show above the fold, folded or not; the final message's go above its answer.
  const processLabels: string[] = [];

  for (let processIdx = firstStepIdx; processIdx <= finalAssistantIdx; processIdx++) {
    const processMessage = messages[processIdx];
    if (processMessage.role === "custom") {
      // Not counted either: a turn whose only extra is a hidden message has no process details.
      if (isHiddenCustomMessage(processMessage)) continue;
      revealProcess ||= context.searchEntryId !== undefined && context.searchEntryId === entryIds[processIdx];
      processMessageCount += 1;
      processLabels.push(...(messageLabels?.[processIdx] ?? []));
      processViews.push(renderRow(rows, processIdx, { attachRef: false, keyPrefix: "process", withLabels: false }));
      continue;
    }
    if (processMessage.role !== "assistant") {
      processLabels.push(...(messageLabels?.[processIdx] ?? []));
      continue;
    }
    const message = processIdx === finalAssistantIdx ? finalViews.process : processMessage;
    // The final message's notices go under its answer when it has one.
    const withNotices = processIdx !== finalAssistantIdx || !finalAnswerMessage;
    if (withNotices) processLabels.push(...(messageLabels?.[processIdx] ?? []));
    const blocks = getDisplayableAssistantBlocks(message);
    if (blocks.length === 0) {
      const notices = withNotices ? getTranscriptNotices(processMessage) : [];
      if (notices.length > 0) processViews.push(<TranscriptNoticeLines key={`process-notices-${messageKeys[processIdx]}`} notices={notices} />);
      continue;
    }
    processKey ??= messageKeys[processIdx];
    processToolCount += countToolCallBlocks(blocks);
    processMessageCount += 1;
    revealProcess ||= context.searchEntryId !== undefined && context.searchEntryId === entryIds[processIdx]
      && (!context.searchBlock || blocks.includes(context.searchBlock));
    processViews.push(renderRow(rows, processIdx, {
      attachRef: false,
      keyPrefix: "process",
      messageOverride: message,
      showTimestamp: false,
      withNotices,
      withLabels: false,
    }));
  }

  const processLabelMark = processLabels.length > 0
    ? <EntryLabelMark key={`process-labels-${messageKeys[start]}`} labels={processLabels} align="start" />
    : null;
  // Only notice lines, from steps that show nothing else: no fold for them.
  if (processMessageCount === 0) {
    if (processLabelMark) rendered.push(processLabelMark);
    rendered.push(...processViews);
  } else if (processViews.length > 0) {
    const answered = collapsesProcessDetails(finalAnswerMessage);
    // The steps inside the fold: the final message's own notices go under its answer.
    const foldedMessages = messages.slice(firstStepIdx, finalAnswerMessage ? finalAssistantIdx : finalAssistantIdx + 1);
    rendered.push(
      <div
        key="process-group"
        ref={processKey === undefined ? undefined : rowRef(context, processKey)}
      >
        {processLabelMark}
        {/* Switching between answered and unanswered leaves resets the group.
            A new prompt or a continuation after compaction only changes its default. */}
        <ProcessDetailsGroup key={answered ? "answered" : "unanswered"} messageCount={processMessageCount} toolCallCount={processToolCount} durationMs={turnDurationMs} cost={sumCost(messages.slice(firstStepIdx, finalAssistantIdx + 1))} cacheMisses={summarizeCacheMisses(foldedMessages)} defaultExpanded={!answered && !foldEarlier} reveal={revealProcess} t={t}>
          {processViews}
        </ProcessDetailsGroup>
      </div>,
    );
  }

  if (finalAnswerMessage) {
    // Each tool call is stored as its own assistant entry, so the
    // final answer alone carries no record of what the turn wrote.
    // Gather the turn's assistant blocks and derive the file list
    // from the write/edit calls among them.
    const turnContent: AssistantContentBlock[] = [];
    for (let i = firstStepIdx; i <= finalAssistantIdx; i++) {
      const m = messages[i];
      if (m?.role === "assistant") {
        for (const b of (m as AssistantMessage).content ?? []) turnContent.push(b);
      }
    }
    const writtenFiles = keepWrittenFiles(finalViews, extractTurnWrittenFiles(turnContent, toolResults, context.cwd));
    rendered.push(renderRow(rows, finalAssistantIdx, {
      messageOverride: finalAnswerMessage,
      writtenFiles,
      // Without process details the turn's time goes under the answer.
      turnDurationMs: processViews.length === 0 ? turnDurationMs : undefined,
      recovery: hasAssistantAnswer(finalAnswerMessage) ? undefined : recovery,
      // Not after a tool call: the same prompt again could repeat what the tools did.
      onRetry: rows.anchored && messages[start].role === "user" && entryIds[start] && processToolCount === 0
        && getAssistantErrorMessage(finalAnswerMessage) ? recovery?.onRetry : undefined,
    }));
  }
  for (let renderIdx = finalAssistantIdx + 1; renderIdx < end; renderIdx++) rendered.push(renderRow(rows, renderIdx));
  return rendered;
}

/**
 * A stopped turn stays open until the next prompt is delivered. A compaction
 * starts a display turn, but its answer finishes the steps above it too. Walk
 * backwards so one answer works across several compactions, not across prompts.
 */
function turnDisplays(
  turns: readonly TranscriptTurn[], messages: readonly AgentMessage[], entryIds: readonly string[],
  liveUserEntryIds: TranscriptContext["liveUserEntryIds"], live: boolean,
): TurnDisplay[] {
  const displays: TurnDisplay[] = [];
  let foldPrevious = false;
  for (let i = turns.length - 1; i >= 0; i--) {
    const { start, end, loose } = turns[i];
    const anchor = messages[start];
    const next = messages[end];
    let last = end - 1;
    while (last >= start && messages[last].role !== "assistant") last--;
    const reply = last >= start ? messages[last] : undefined;
    const stopped = reply?.role === "assistant" && reply.stopReason === "aborted";
    // Another tab can see agent_start before the new prompt. Keep the stopped
    // group mounted, including anything the reader opened in it.
    if (loose || (live && !next && !stopped)) {
      displays[i] = "flat";
      foldPrevious = false;
      continue;
    }
    // An optimistic bubble can still be refused or moved into the queue.
    const promptedAfterStop = stopped && next?.role === "user" && !isHiddenMessage(next)
      && (entryIds[end] !== undefined || liveUserEntryIds.has(next));
    displays[i] = foldPrevious || promptedAfterStop ? "fold" : "normal";
    foldPrevious = anchor.role === "custom" && anchor.customType === "compaction"
      && (displays[i] === "fold" || (!!reply && hasFinalAssistantAnswer(reply)));
  }
  return displays;
}

interface TranscriptRowsProps extends TranscriptData {
  context: TranscriptContext;
  /** The first message shown: a side chat's inherited history may be folded away. */
  from: number;
  /** Whether each message from `from` on starts a turn (getTurnAnchors()). */
  turnAnchors: readonly boolean[];
  /** The side chat's boundary message, -1 for none. */
  boundaryIndex: number;
  /** A run is under way or a reply streams: the last turn shows message by message. */
  live: boolean;
  isStreaming: boolean;
  recovery: TranscriptRecovery;
  lastUserRowRef: RefObject<HTMLDivElement | null>;
  attachRows: (element: HTMLElement | null) => void;
}

/**
 * The transcript's saved messages. Everything a run changes many times a second (its phase, the
 * reply being streamed, usage, notices, statuses) stays out of here; a message, a tool's output or
 * its clock renders the turn, and in a running turn the group of steps, that holds it.
 */
export const TranscriptRows = memo(function TranscriptRows({
  context, from, turnAnchors, boundaryIndex, live, isStreaming, recovery, lastUserRowRef, attachRows, ...data
}: TranscriptRowsProps) {
  const { messages, messageKeys, entryIds } = data;
  const [known] = useState(createTranscriptKeys);
  const turns = useMemo(
    () => transcriptTurns(messageKeys, from, (index) => Boolean(turnAnchors[index - from]), boundaryIndex, known),
    [messageKeys, from, turnAnchors, boundaryIndex, known],
  );

  const displays = useMemo(
    () => turnDisplays(turns, messages, entryIds, context.liveUserEntryIds, live),
    [turns, messages, entryIds, context.liveUserEntryIds, live],
  );

  // The prompt a send anchors at the top: read by the chat's own layout effects, which run after this one.
  useLayoutEffect(() => {
    let index = messages.length - 1;
    while (index >= from && (messages[index].role !== "user" || isHiddenMessage(messages[index]))) index--;
    lastUserRowRef.current = index >= from ? context.rowElements.get(messageKeys[index]) ?? null : null;
  });

  return (
    <div ref={attachRows} className="transcript-rows">
      {turns.map((turn, index) => {
        const last = turn.end === messages.length;
        return (
          <TurnRows
            key={turn.key}
            {...data}
            context={context}
            known={known}
            start={turn.start}
            end={turn.end}
            anchored={turn.anchored}
            replied={false}
            streamingBelow={last && isStreaming}
            display={displays[index]}
            recovery={last && !isStreaming ? recovery : undefined}
          />
        );
      })}
    </div>
  );
});
