"use client";
import { registerAbortHandler } from "@/hooks/useKeyboardShortcuts";
import { getSideChatHistoryState, isHiddenRelation, SIDE_BOUNDARY_MESSAGE_TYPE } from "@/lib/session-family";
import Image from "next/image";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  BashExecutionMessage,
  BlockingExtensionUiRequest,
  ExtensionUiRequest,
  SessionInfo,
  SessionTreeNode,
  ToolResultMessage,
  UserMessage,
} from "@/lib/types";
import type { FileLinkTarget } from "@/lib/file-links";
import { normalizeCustomPanelLines, stripAnsi } from "@/lib/ansi";
import { splitNoticeLinks, splitNoticeText } from "@/lib/notice-text";
import { EXTENSION_DIALOG_BASE_WIDTH, fitExtensionDialogWidth } from "@/lib/extension-dialog-fit";
import { applyTerminalModifiers, terminalExtraKeySequence, type TerminalExtraKey } from "@/lib/terminal-extra-keys";
import {
  collapsesProcessDetails,
  isAssistantAborted,
  countToolCallBlocks,
  getDisplayableAssistantBlocks,
  getTurnAnchors,
  hasAssistantAnswer,
  hasTurnRef,
  isHiddenCustomMessage,
  isHiddenMessage,
  splitFinalAssistantBlocks,
  liveOutputPreview,
  LIVE_OUTPUT_PREVIEW_LINES,
  sumCost,
} from "@/lib/message-display";
import { extractTurnWrittenFiles, type WrittenFile } from "@/lib/turn-written-files";
import { getFinalAnswerViews, keepWrittenFiles, type FinalAnswerViews } from "@/lib/turn-views";
import { getTurnDurationMs, recordedMs } from "@/lib/turn-duration";
import { shortenText } from "@/lib/text-cut";
import type { DroppedItem } from "@/lib/file-upload-client";
import { attachFilesToChat, dropIntoChat, type ChatDropTarget } from "@/lib/chat-drop";
import type { SessionReferenceTarget } from "@/lib/session-reference-target";
import { MessageView } from "./MessageView";
import { MarkdownBody } from "./MarkdownBody";
import { ChatInput, type ChatInputHandle } from "./ChatInput";
import { getUserMessageDraftImages, getUserMessageText } from "@/lib/composer-images";
import { DirectoryPicker } from "./DirectoryPicker";
import { GetStarted } from "./GetStarted";
import { lastSeenNoModels, recordModelAvailability, showsModelOnboarding } from "@/lib/model-onboarding";
import { ChatMinimap, minimapHasRows, useMessageRefs } from "./ChatMinimap";
import { EntryLabelMark } from "./EntryLabel";
import { MobileMinimap } from "./MobileMinimap";
import { QuoteSelectionPopover } from "./QuoteSelectionPopover";
import { ExtensionHeader, ExtensionStatusBar } from "./ExtensionStatusBar";
import { AnsiText } from "./AnsiText";
import { CloseIcon } from "./SidebarIcons";
import { TerminalExtraKeys, useTerminalExtraKeysVisible, useTerminalModifiers } from "./TerminalExtraKeys";
import { CustomUiKeyInput } from "./CustomUiKeyInput";
import { createLongLivedUiFeed, type LongLivedUiFeed } from "@/lib/long-lived-ui-feed";
import { createChatToolbarFeed, type ChatToolbarFeed } from "@/lib/chat-toolbar-feed";
import { labelsByMessage, type EntryLabels } from "@/lib/entry-labels";
import { PluginUiCard, showsPluginUiCard } from "./PluginUiCard";
import { useI18n } from "@/hooks/useI18n";
import { phaseLabel } from "@/lib/chat-phase-label";
import { useAgentSession, type AgentEndInfo, type NewSessionChoices } from "@/hooks/useAgentSession";
import { useTranscriptScroll, type TranscriptScroll } from "@/hooks/useTranscriptScroll";
import type { NoticeItem } from "@/lib/notice-queue";
import { selectHasStreamingContent, selectIsStreaming, selectStreamingMessage, useStreamingSelector } from "@/hooks/useStreamingSelector";
import type { StreamingStore } from "@/lib/streaming-message";
import { streamRateKey } from "@/lib/stream-token-rate";
import { useDragDrop } from "@/hooks/useDragDrop";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { useSkipOffscreenRows } from "@/hooks/useSkipOffscreenRows";
import type { DebugClientSession } from "@/lib/debug-types";
import type { AppUpdateResponse } from "@/lib/api-types";
import type { ToolEntry } from "@/lib/tool-presets";
import type { ModelsSettingsTarget, SettingsSection } from "@/lib/settings-navigation";
import { getTranscriptNotices, summarizeCacheMisses } from "@/lib/transcript-notices";
import { TranscriptNoticeLines } from "@/components/TranscriptNotices";
import { ProcessDetailsGroup } from "./ProcessDetailsGroup";
import { RunThoughtPreview } from "./RunThoughtPreview";
import { currentRunStep, newestThoughtText, opensInSteps } from "@/lib/process-details";
import { createStepsFeed, type ProcessStepTurn, type StepsFeed } from "@/lib/steps-feed";
import { findChatScrollAnchor, type ChatScrollPosition } from "@/lib/chat-scroll-position";
import { claimDoneChime, DONE_CHIME_SAME_EVENT_MS } from "@/lib/done-chime";
import {
  captureScrollAnchor,
  forgetRequestedCursor,
  getPromptAnchorSpacerHeight,
  getVisibleRenderWindow,
  isScrollAtTail,
  loadOlderHistoryPage,
  onHistorySentinel,
  restoreScrollAnchor,
  VISIBLE_PAGE_SIZE,
  type ScrollAnchor,
} from "@/lib/chat-lazy-load";
import { errorMessage } from "@/lib/errors";
import { WebCardContext, type WebCardContextValue } from "@/components/web-card-context";
import { useWebCards } from "@/hooks/useWebCards";
import { useTerminalColumns } from "@/hooks/useTerminalColumns";

interface Props {
  session: SessionInfo | null;
  searchTarget?: { sessionId: string; entryId: string; blockIndex?: number } | null;
  onSearchTargetHandled?: (target: { sessionId: string; entryId: string }) => void;
  initialScrollPosition?: ChatScrollPosition | null;
  onScrollPositionChange?: (sessionId: string, position: ChatScrollPosition) => void;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  /** The chat's project (`workspaceKeyOf`), which a tool preset pick is remembered for. */
  projectKey?: string | null;
  /** Shown above the composer while a fresh composer is still empty: where its session starts. */
  newSessionContextBar?: ReactNode;
  /** A fresh composer's model and reasoning picks, carried from the composer it replaces. */
  initialNewSessionChoices?: NewSessionChoices | null;
  onNewSessionChoicesChange?: (choices: NewSessionChoices) => void;
  onAgentEnd?: (end: AgentEndInfo) => void;
  onSessionEnded?: (sessionId: string) => void;
  onToolEnd?: (toolName: string) => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string) => void;
  onSessionForked?: (newSessionId: string, session?: SessionInfo) => void;
  /** A subagent's or side chat's tab beside the main chat: the page's global shortcuts stay with the main chat. */
  panel?: boolean;
  /** The phone minimap is open from the top bar. */
  mobileMinimapOpen?: boolean;
  onMobileMinimapClose?: () => void;
  /** `/side`: a side chat was forked from this session; open its tab. */
  onSideSession?: (session: SessionInfo, prompt: string | null) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  /**
   * The main chat's side of the page's toolbar (branches, system prompt and tools, session info
   * and usage, the debug panel's reader); null once this chat unmounts.
   */
  onToolbarFeed?: (feed: ChatToolbarFeed | null) => void;
  /**
   * The main chat's long-lived custom UIs (a game a command opened), for the right panel's tabs;
   * null once this chat unmounts. A panel chat keeps its own in the floating extension panel.
   */
  onLongLivedUiFeed?: (feed: LongLivedUiFeed | null) => void;
  /**
   * The main chat's process details for the right panel's steps tab; null once this chat
   * unmounts. With `processDetailsInPanel`, a folded turn's line opens them there instead.
   */
  onStepsFeed?: (feed: StepsFeed | null) => void;
  processDetailsInPanel?: boolean;
  onOpenProcessSteps?: (turnId: string) => void;
  visibleStepsTurnId?: string | null;
  onSessionStatsPanelOpen?: () => void;
  /** Opens Settings on a section: a bare `/mcp` that pi's built-in MCP extension owns opens Settings › MCP. */
  onOpenSettings?: (section: SettingsSection, modelsTarget?: ModelsSettingsTarget) => void;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  /** Files dropped onto the chat were written into the working directory. */
  onFilesUploaded?: () => void;
  onOpenSubagent?: (sessionId: string, label: string) => void;
  quoteSelectionEnabled?: boolean;
  initialPrompt?: string;
  onInitialPromptConsumed?: () => void;
  /** Completion sound state + controls, owned by AppShell so tasks finishing in
   *  a non-active workspace can still ring. */
  soundEnabled?: boolean;
  onSoundToggle?: () => void;
  playDoneSound?: () => void;
  unlockAudio?: () => void;
  /** Keeps the completion sound's audio running until the returned release is called. */
  holdAudio?: () => () => void;
}
const CHAT_MINIMAP_WIDTH = 36;
const CHAT_COLUMN_PADDING = 16;

// One update check per page. Every fresh composer mounts the header again
// (each move of the new-session bar does), and a link that turned up late
// each time would lengthen the versions line under the reader's eyes; from
// the second header on it is there in the first paint.
let appUpdateCheck: Promise<AppUpdateResponse | null> | null = null;
let appUpdateFound: AppUpdateResponse | null = null;

function checkAppUpdate(): Promise<AppUpdateResponse | null> {
  appUpdateCheck ??= fetch("/api/app-update")
    .then(async (response) => {
      if (!response.ok) return null;
      const result = await response.json() as AppUpdateResponse;
      return result.updateAvailable && result.latestVersion && result.releaseUrl ? result : null;
    })
    .then((result) => {
      appUpdateFound = result;
      return result;
    })
    .catch(() => {
      // Update checks are best-effort and must not interrupt a new session;
      // a later header asks again.
      appUpdateCheck = null;
      return null;
    });
  return appUpdateCheck;
}

function NewSessionUpdateLink({
  label,
}: {
  label: (version: string) => string;
}) {
  const [update, setUpdate] = useState<AppUpdateResponse | null>(() => appUpdateFound);

  useEffect(() => {
    if (appUpdateFound) return;
    let cancelled = false;
    void checkAppUpdate().then((result) => {
      if (!cancelled && result) setUpdate(result);
    });
    return () => { cancelled = true; };
  }, []);

  if (!update) return null;
  const accessibleLabel = label(update.latestVersion);

  // In the versions line, after the version in use: "→ v<latest> ↗".
  return (
    <>
      <span className="new-session-meta-arrow" aria-hidden="true">→</span>
      <a
        className="new-session-update"
        href={update.releaseUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={accessibleLabel}
        aria-label={accessibleLabel}
      >
        v{update.latestVersion}
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 17 17 7" />
          <path d="M7 7h10v10" />
        </svg>
      </a>
    </>
  );
}

function hasFinalAssistantAnswer(message: AgentMessage): boolean {
  if (message.role !== "assistant") return false;
  return splitFinalAssistantBlocks(message as AssistantMessage).answerBlocks.some((block) => (
    block.type === "image" || (block.type === "text" && block.text.trim().length > 0)
  ));
}

function findFinalAssistantIndex(messages: AgentMessage[], userIdx: number, endIdx: number, stepsInPanel: boolean): number {
  let lastAssistantIdx = -1;
  for (let candidateIdx = endIdx - 1; candidateIdx > userIdx; candidateIdx--) {
    const message = messages[candidateIdx];
    if (message.role !== "assistant") continue;
    if (lastAssistantIdx === -1) {
      lastAssistantIdx = candidateIdx;
      // In Steps mode the stopped message owns the marker, even if an earlier
      // intermediate message had text. Its process must not spill below the fold.
      if (stepsInPanel && isAssistantAborted(message as AssistantMessage)) return candidateIdx;
    }
    if (hasFinalAssistantAnswer(message)) return candidateIdx;
  }
  return lastAssistantIdx;
}

function getUserInputText(message: AgentMessage): string | null {
  if (message.role !== "user") return null;
  if (typeof message.content === "string") {
    const text = message.content.trim();
    return text.length > 0 ? text : null;
  }
  const text = message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
  return text.length > 0 ? text : null;
}

/** A turn's first prompt line, for the steps tab's turn switch. */
function stepsTurnLabel(message: AgentMessage | undefined): string {
  const text = message ? getUserInputText(message) : null;
  if (!text) return "";
  return shortenText(text.replace(/\s+/g, " ").trim(), 60);
}

/** Whether this page has already put the caret in the main composer once (#1973). */
let composerFocusedOnPageLoad = false;
const noop = () => {};

export function ChatWindow({ session, searchTarget, onSearchTargetHandled, initialScrollPosition, onScrollPositionChange, sessionRunning, newSessionCwd, newSessionDraftKey, projectKey, newSessionContextBar, initialNewSessionChoices, onNewSessionChoicesChange, onAgentEnd, onSessionEnded, onToolEnd, onAttentionNeeded, onSessionCreated, onSessionForked, panel = false, mobileMinimapOpen = false, onMobileMinimapClose, onSideSession, modelsRefreshKey, chatInputRef, onToolbarFeed, onLongLivedUiFeed, onStepsFeed, processDetailsInPanel = false, onOpenProcessSteps, visibleStepsTurnId, onSessionStatsPanelOpen, onOpenSettings, onOpenFile, onFilesUploaded, onOpenSubagent, quoteSelectionEnabled = false, initialPrompt, onInitialPromptConsumed, soundEnabled = true, onSoundToggle, playDoneSound = () => {}, unlockAudio, holdAudio }: Props) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const completionNotificationsEnabled = !isHiddenRelation(session?.relation);

  // A page load puts the caret in the main composer once it renders, as pi's TUI editor has
  // the keys from the start (#1973). Once per page: a session opened later from the sidebar
  // leaves focus where it was, and a new session focuses its own composer (#1313). Not on a
  // phone or tablet, whose keyboard would cover the page, nor over focus already moved.
  useEffect(() => {
    if (panel || composerFocusedOnPageLoad || !chatInputRef?.current) return;
    composerFocusedOnPageLoad = true;
    if (isMobile || window.matchMedia?.("(pointer: coarse)").matches) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      chatInputRef.current?.focus();
    });
  });

  // Wrap onAgentEnd to play the completion sound. This is more reliable than
  // wrapping handleAgentEventRef because useAgentSession overwrites that ref
  // on every render (it syncs the latest callback), which would blow away an
  // externally-installed wrapper after the first re-render.
  const playDoneSoundRef = useRef(playDoneSound);
  playDoneSoundRef.current = playDoneSound;
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const extensionDialogShownRef = useRef(false);
  const wrappedOnAgentEnd = useCallback((end: AgentEndInfo) => {
    // A run someone stopped did not finish anything, and one whose subagents still work did not finish the task.
    if (completionNotificationsEnabled && soundEnabledRef.current && !end.aborted && !end.subagentsActive) {
      // Another page showing this session got the same agent_end (#1688).
      const sid = sessionIdRef.current ?? session?.id;
      if (!sid || claimDoneChime([sid], Date.now() - DONE_CHIME_SAME_EVENT_MS)) playDoneSoundRef.current();
    }
    onAgentEnd?.(end);
  // sessionIdRef is useAgentSession's ref, declared below: a dependency would read it before then.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [completionNotificationsEnabled, onAgentEnd, session?.id]);

  const initialScrollPositionRef = useRef(searchTarget ? null : initialScrollPosition ?? null);
  const [pendingScrollRestore, setPendingScrollRestore] = useState<Extract<ChatScrollPosition, { atBottom: false }> | null>(() => {
    const position = initialScrollPositionRef.current;
    return position && !position.atBottom ? position : null;
  });
  const [restoreAnchorReady, setRestoreAnchorReady] = useState(false);
  // The session hook runs before the transcript's scroll (which reads its messages), so it
  // reaches the scroll through this ref: both calls come from events, after the first commit.
  const transcriptScrollRef = useRef<TranscriptScroll | null>(null);
  const anchorSentPrompt = useCallback(() => transcriptScrollRef.current?.anchorPrompt(), []);
  const followStreamOutput = useCallback(() => transcriptScrollRef.current?.followLiveOutput(), []);
  const isReadingHistory = useCallback(() => transcriptScrollRef.current?.isReadingHistory() ?? false, []);
  // The page's toolbar reads this chat through one feed (lib/chat-toolbar-feed.ts): the session
  // hook's reports go into it, and AppShell subscribes to it.
  const [toolbarFeed] = useState(createChatToolbarFeed);
  const [toolbarReports] = useState(() => ({
    onBranchDataChange: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean, labels: EntryLabels | undefined) => {
      toolbarFeed.setActions({ changeLeaf: onLeafChange });
      toolbarFeed.set({ branchTree: tree, branchActiveLeafId: activeLeafId, branchSwitchLocked: locked, branchLabels: labels });
    },
    onSystemPromptChange: (prompt: string | null) => toolbarFeed.set({ systemPrompt: prompt }),
    onSystemToolsChange: (tools: ToolEntry[] | null) => toolbarFeed.set({ systemTools: tools }),
    onSystemInfoLoaderChange: (loader: (() => Promise<void>) | null) => toolbarFeed.setActions({ loadSystemInfo: loader ?? undefined }),
    onDebugSnapshotReaderChange: (reader: (() => DebugClientSession) | null) => toolbarFeed.setActions({ readDebugSnapshot: reader ?? undefined }),
  }));
  useEffect(() => {
    if (!onToolbarFeed) return;
    onToolbarFeed(toolbarFeed);
    return () => onToolbarFeed(null);
  }, [toolbarFeed, onToolbarFeed]);

  // Process details in the right panel's steps tab: the chat builds each turn's rows in
  // the render below and hands them over after it commits; only the pane listens, so a
  // closed tab costs nothing. A panel chat (a side chat or subagent tab) has no right
  // panel of its own and keeps process details inline.
  const stepsInPanel = processDetailsInPanel && !panel && onOpenProcessSteps !== undefined && onStepsFeed !== undefined;
  const [stepsFeed] = useState(createStepsFeed);
  const stepsTurnsRef = useRef<ProcessStepTurn[]>([]);
  useEffect(() => {
    if (!stepsInPanel) return;
    onStepsFeed(stepsFeed);
    return () => onStepsFeed(null);
  }, [stepsInPanel, onStepsFeed, stepsFeed]);
  useLayoutEffect(() => {
    stepsFeed.set(stepsInPanel ? stepsTurnsRef.current : []);
  });

  const {
    data: sessionData,
    loading, error, messages, activeToolResults, toolClocks, entryIds, messageKeys, liveUserEntryIds, historyCursor, hasEarlierMessages, earlierTurnCount, streamingStore,
    agentRunning, bashRunning, pendingBash, modelNames, modelList, modelsListed, modelError, missingCwd, canForkMissingCwd, modelScopeWarnings, isModelScopeActive, allModelList, modelThinkingLevels, modelThinkingLevelMaps, toolPreset, thinkingLevel,
    retryInfo, contextUsage, forkingEntryId,
    isCompacting, compactError, compactResult, displayModel: displayModelValue, modelSwitching, sessionStats,
    slashCommands, slashCommandsLoading, queuedMessages,
    notices, awaitsAnswer, extensionDialog, waitingExtensionDialogCount, waitingCustomUis, longLivedCustomUis, extensionStatuses, extensionWidgets, extensionFooter, extensionHeader, respondToExtensionUi, sendExtensionCustomInput, resizeExtensionCustomUi, resizeExtensionFooter, setNoticePaused, addNotice, dismissNotice,
    webCardWaits, webCardFallbacks, webCardsRevision, answerWebCard, messageWebCard, fallBackWebCard, commandSessionId,
    isAutoModelSelection,
    isAutoThinkingSelection,
    defaultModel,
    savedDefaultThinkingLevel,
    agentPhase,
    isNew,
    editEntryId,
    sessionIdRef, agentRunningRef,
    handleSend, handleAbort, startSideChat, handleFork, forkIntoCwd, handleEditContent, cancelEdit, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    dismissCompactError,
    handleRecallQueue,
    handleBuiltinSlashCommand,
    handleToolPresetChange, handleThinkingLevelChange, handleSetDefaultModel, handleSetDefaultThinkingLevel, loadSlashCommands, requestArgumentCompletions, loadAllModels,
    loadContext, activeLeafId,
  } = useAgentSession({
    session, sessionRunning, newSessionCwd, newSessionDraftKey, projectKey, initialNewSessionChoices, onNewSessionChoicesChange, onAgentEnd: wrappedOnAgentEnd, onSessionEnded, onToolEnd, onAttentionNeeded, onSessionCreated, onSessionForked, onSideSession,
    modelsRefreshKey, chatInputRef, onSessionStatsPanelOpen, onOpenSettings, t,
    ...toolbarReports,
    onPromptSent: anchorSentPrompt,
    onStreamOutput: followStreamOutput,
    isReadingHistory,
  });
  const transcriptScroll = useTranscriptScroll({
    messageCount: messages.length,
    loading,
    agentRunning,
    agentRunningRef,
    deferInitialScroll: Boolean(pendingScrollRestore),
  });
  const {
    scrollContainerRef, lastUserMsgRef, showScrollToBottom, promptAnchorActive,
    scrollToBottom, scrollToLatest, scrollByPage, scrollToMessage, scrollUserMsgToTop,
  } = transcriptScroll;
  useLayoutEffect(() => {
    transcriptScrollRef.current = transcriptScroll;
  });
  // Only whether a reply is streaming and has content yet: the chunks themselves
  // re-render StreamingReply alone.
  const isStreaming = useStreamingSelector(streamingStore, selectIsStreaming);
  const hasStreamingContent = useStreamingSelector(streamingStore, selectHasStreamingContent);
  const getStreamingMessage = useCallback(() => streamingStore.getState().streamingMessage, [streamingStore]);
  const sessionBusy = agentRunning || bashRunning;
  // An extension's dialog, panel or claimed web card waits on the person. In pi's TUI it holds the
  // keys meanwhile, so Esc is its own (cancel, or a long-lived component's own use) and never
  // reaches the editor's interrupt. Esc outside it here stops nothing; Stop still does.
  // A long-lived UI opens in a right-panel tab beside the main chat; a panel chat has no
  // panel of its own, so it shows them in the floating extension panel after the waiting ones.
  const floatingCustomUis = useMemo(
    () => panel ? [...waitingCustomUis, ...longLivedCustomUis] : waitingCustomUis,
    [panel, waitingCustomUis, longLivedCustomUis],
  );
  const extensionCustomUi = floatingCustomUis[0] ?? null;
  const waitingExtensionCustomUiCount = Math.max(0, floatingCustomUis.length - 1);
  const customUiHandlersRef = useRef({ input: sendExtensionCustomInput, answer: answerWebCard, message: messageWebCard, fallBack: fallBackWebCard });
  customUiHandlersRef.current = { input: sendExtensionCustomInput, answer: answerWebCard, message: messageWebCard, fallBack: fallBackWebCard };
  const [longLivedUiFeed] = useState(() => createLongLivedUiFeed({
    input: (request, data) => customUiHandlersRef.current.input(request, data),
    answer: (requestId, value) => customUiHandlersRef.current.answer(requestId, value),
    message: (requestId, message) => customUiHandlersRef.current.message(requestId, message),
    fallBack: (requestId) => customUiHandlersRef.current.fallBack(requestId),
  }));
  useEffect(() => {
    if (!panel) longLivedUiFeed.set(longLivedCustomUis);
  }, [panel, longLivedUiFeed, longLivedCustomUis]);
  useEffect(() => {
    if (!panel) longLivedUiFeed.setCards({ sessionId: commandSessionId, fallbacks: webCardFallbacks });
  }, [panel, longLivedUiFeed, commandSessionId, webCardFallbacks]);
  useEffect(() => {
    if (panel || !onLongLivedUiFeed) return;
    onLongLivedUiFeed(longLivedUiFeed);
    return () => onLongLivedUiFeed(null);
  }, [panel, longLivedUiFeed, onLongLivedUiFeed]);
  const extensionUiWaiting = Boolean(extensionDialog || extensionCustomUi || webCardWaits.size > 0);
  // The new session starts with the forked message in its composer, ready to send again or change.
  const forkFromMessage = useCallback((entryId: string, message: UserMessage) => {
    void handleFork(entryId, { value: getUserMessageText(message), images: getUserMessageDraftImages(message) });
  }, [handleFork]);
  // While this session's run is under way its chime may come with the phone
  // locked, where a suspended context cannot start again (#1157).
  useEffect(() => {
    if (!agentRunning || !holdAudio) return;
    return holdAudio();
  }, [agentRunning, holdAudio]);
  // The folder picker of the missing-folder banner's Fork, and its refusal.
  const [forkPickerOpen, setForkPickerOpen] = useState(false);
  const [forkPickerBusy, setForkPickerBusy] = useState(false);
  const [forkPickerError, setForkPickerError] = useState<string | null>(null);
  const openForkPicker = useCallback(() => {
    setForkPickerError(null);
    setForkPickerOpen(true);
  }, []);
  const handleForkPick = useCallback(async (cwd: string) => {
    setForkPickerError(null);
    setForkPickerBusy(true);
    const error = await forkIntoCwd(cwd);
    setForkPickerBusy(false);
    if (error) setForkPickerError(error);
    else setForkPickerOpen(false);
  }, [forkIntoCwd]);

  // The composer's Side chat button: its draft goes back on a refusal, as a failed send's does.
  const askInSideChat = useCallback(async (message: string) => {
    let refusal: string | null;
    try {
      refusal = await startSideChat(message);
    } catch (error) {
      refusal = errorMessage(error);
    }
    if (!refusal) return;
    chatInputRef?.current?.restoreSubmission(message);
    addNotice({ type: "error", message: refusal });
  }, [addNotice, chatInputRef, startSideChat]);

  const initialPromptSentRef = useRef(false);
  useEffect(() => {
    if (loading || error || !initialPrompt || initialPromptSentRef.current) return;
    initialPromptSentRef.current = true;
    onInitialPromptConsumed?.();
    void handleSend(initialPrompt);
  }, [initialPrompt, loading, error, handleSend, onInitialPromptConsumed]);

  // One sound when a dialog appears with none on screen. A dialog queued behind
  // another one surfaces the moment the user answers that one, so it stays quiet.
  useEffect(() => {
    const surfaced = Boolean(extensionDialog) && !extensionDialogShownRef.current;
    extensionDialogShownRef.current = Boolean(extensionDialog);
    if (!completionNotificationsEnabled || !surfaced) return;
    playDoneSoundRef.current();
  }, [completionNotificationsEnabled, extensionDialog]);

  // Register the abort handler for the global Esc shortcut
  useEffect(() => {
    if (!panel) registerAbortHandler(sessionBusy && !extensionUiWaiting ? handleAbort : null);
  }, [panel, sessionBusy, extensionUiWaiting, handleAbort]);

  // --- Lazy-load historical messages ---
  // Only render the last N messages initially. When the user scrolls to the
  // top, load another page while keeping the scroll position stable.
  const [visibleCount, setVisibleCount] = useState(VISIBLE_PAGE_SIZE);
  // State, not a ref: the sentinel can appear with nothing else changing (a
  // finished turn regrouped into more rows), and must get an observer then.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const messageContentRef = useRef<HTMLDivElement | null>(null);
  // The transcript's rows, each a direct child: the scroll position is kept by
  // one of them, and rows far off screen skip layout (useSkipOffscreenRows).
  const transcriptRowsRef = useRef<HTMLElement | null>(null);
  const attachTranscriptRows = useSkipOffscreenRows(transcriptRowsRef);
  // Where the reader is while rows above them are about to change (a page
  // landing, the window widening, or side history opening), so they stay put.
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const captureAnchor = useCallback(() => {
    const container = scrollContainerRef.current;
    const rows = transcriptRowsRef.current;
    scrollAnchorRef.current = container && rows ? captureScrollAnchor(container, rows) : null;
  }, [scrollContainerRef]);
  const [showSideContext, setShowSideContext] = useState(false);
  useEffect(() => { setShowSideContext(false); }, [session?.id]);
  const sideHistory = useMemo(
    () => getSideChatHistoryState(messages, hasEarlierMessages, showSideContext),
    [messages, hasEarlierMessages, showSideContext],
  );
  const toggleSideContext = useCallback(() => {
    if (!showSideContext) captureAnchor();
    setShowSideContext((prev) => !prev);
  }, [showSideContext, captureAnchor]);
  const loadingOlderRef = useRef(false);
  const restoreStartedRef = useRef(false);
  const pendingScrollRestoreRef = useRef(pendingScrollRestore);
  pendingScrollRestoreRef.current = pendingScrollRestore;
  const [pendingSearchScroll, setPendingSearchScroll] = useState<Props["searchTarget"]>(null);
  const searchMessage = messages[entryIds.indexOf(pendingSearchScroll?.entryId ?? "")];
  const searchBlock = searchMessage?.role === "assistant"
    ? (pendingSearchScroll?.blockIndex === undefined
      ? searchMessage.content.find((block) => block.type === "text")
      : searchMessage.content[pendingSearchScroll.blockIndex])
    : undefined;
  const searchHistoryRef = useRef({ entryIds, historyCursor, hasEarlierMessages });
  searchHistoryRef.current = { entryIds, historyCursor, hasEarlierMessages };
  // The cursor of the older page asked for last, kept until the next cursor
  // renders (loadOlderHistoryPage() in lib/chat-lazy-load.ts).
  const requestedCursorRef = useRef<string | null>(null);
  const loadOlderPage = useCallback((sid: string, before: string, options?: { tail?: number; through?: string; signal?: AbortSignal }) => (
    loadOlderHistoryPage(requestedCursorRef, before, () => loadContext(sid, activeLeafId, before, options))
  ), [activeLeafId, loadContext]);
  useEffect(() => {
    forgetRequestedCursor(requestedCursorRef, historyCursor);
  }, [historyCursor]);

  useLayoutEffect(() => {
    const sessionId = session?.id;
    const container = scrollContainerRef.current;
    const rows = transcriptRowsRef.current;
    if (!sessionId || !onScrollPositionChange || !container || !rows) return;
    return () => {
      if (pendingScrollRestoreRef.current) return;
      if (isScrollAtTail(container.scrollTop, container.clientHeight, container.scrollHeight)) {
        onScrollPositionChange(sessionId, { atBottom: true });
        return;
      }
      const viewportTop = container.getBoundingClientRect().top;
      const candidates = Array.from(rows.children).flatMap((element) => {
        if (!(element instanceof HTMLElement) || !element.dataset.entryId) return [];
        const rect = element.getBoundingClientRect();
        return [{ entryId: element.dataset.entryId, top: rect.top, bottom: rect.bottom }];
      });
      const anchor = findChatScrollAnchor(candidates, viewportTop);
      if (!anchor) return;
      onScrollPositionChange(sessionId, {
        atBottom: false,
        ...anchor,
        oldestEntryId: searchHistoryRef.current.historyCursor,
      });
    };
  }, [loading, onScrollPositionChange, scrollContainerRef, session?.id]);

  useEffect(() => {
    if (searchTarget) setPendingScrollRestore(null);
  }, [searchTarget]);

  useEffect(() => {
    const position = pendingScrollRestore;
    const sessionId = session?.id;
    if (!position || !sessionId || loading || searchTarget || restoreStartedRef.current) return;
    restoreStartedRef.current = true;
    const controller = new AbortController();

    const locate = async () => {
      const initialHistory = searchHistoryRef.current;
      if (initialHistory.entryIds.includes(position.anchorEntryId)) {
        setVisibleCount((current) => Math.max(current, initialHistory.entryIds.length * 2));
        setRestoreAnchorReady(true);
        return;
      }

      loadingOlderRef.current = true;
      let before = initialHistory.historyCursor;
      let hasMore = initialHistory.hasEarlierMessages;
      try {
        while (hasMore && before && !controller.signal.aborted) {
          const context = await loadOlderPage(sessionId, before, { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!context) {
            scrollToBottom("instant");
            setPendingScrollRestore(null);
            return;
          }
          setVisibleCount((current) => current + Math.max(VISIBLE_PAGE_SIZE, context.messages.length * 2));
          if (context.entryIds.includes(position.anchorEntryId)) {
            setRestoreAnchorReady(true);
            return;
          }
          if (context.oldestEntryId === position.oldestEntryId) break;
          before = context.oldestEntryId;
          hasMore = context.hasMore;
        }
        if (!controller.signal.aborted) {
          scrollToBottom("instant");
          setPendingScrollRestore(null);
        }
      } finally {
        loadingOlderRef.current = false;
      }
    };

    void locate();
    return () => {
      controller.abort();
      // A branch change cancels restoration and must reveal the new context.
      setPendingScrollRestore(null);
    };
  }, [activeLeafId, loadOlderPage, loading, pendingScrollRestore, scrollToBottom, searchTarget, session?.id]);

  useLayoutEffect(() => {
    const position = pendingScrollRestore;
    const rows = transcriptRowsRef.current;
    if (!position || !rows || searchTarget) return;
    const element = Array.from(rows.children).find((candidate) => (
      candidate instanceof HTMLElement && candidate.dataset.entryId === position.anchorEntryId
    ));
    if (element instanceof HTMLElement) {
      scrollToMessage(element, position.anchorOffset);
      setPendingScrollRestore(null);
      return;
    }
    if (restoreAnchorReady) {
      scrollToBottom("instant");
      setPendingScrollRestore(null);
    }
  }, [entryIds, pendingScrollRestore, restoreAnchorReady, scrollToBottom, scrollToMessage, searchTarget, visibleCount]);

  useEffect(() => {
    if (!searchTarget || loading) return;
    const controller = new AbortController();
    // An aborted page never lands (loadContext() drops it), so the abort lets go of the history at once.
    let holdsHistory = false;
    const letGo = () => {
      if (holdsHistory) loadingOlderRef.current = false;
      holdsHistory = false;
    };
    const locate = async () => {
      const history = searchHistoryRef.current;
      let found = history.entryIds.includes(searchTarget.entryId);
      let loaded = 0;
      if (!found && history.hasEarlierMessages && history.historyCursor && !loadingOlderRef.current) {
        loadingOlderRef.current = true;
        holdsHistory = true;
        captureAnchor();
        try {
          // One page down through the hit, however far up it is; none when it is on another branch.
          const context = await loadOlderPage(searchTarget.sessionId, history.historyCursor, { through: searchTarget.entryId, signal: controller.signal });
          found = Boolean(context?.entryIds.includes(searchTarget.entryId));
          loaded = context?.entryIds.length ?? 0;
          // Nothing landed: no place to hold.
          if (!context) scrollAnchorRef.current = null;
        } finally {
          letGo();
        }
      }
      if (controller.signal.aborted) return;
      if (found) {
        // The hit's own scroll takes the reader there.
        scrollAnchorRef.current = null;
        // Rows from the hit to the end: an answer and its thinking are two.
        setVisibleCount((current) => Math.max(current, (history.entryIds.length + loaded) * 2));
        setPendingSearchScroll(searchTarget);
      } else {
        onSearchTargetHandled?.(searchTarget);
      }
    };
    void locate();
    return () => {
      controller.abort();
      letGo();
    };
  }, [searchTarget, loading, loadOlderPage, onSearchTargetHandled, captureAnchor]);

  useLayoutEffect(() => {
    if (!pendingSearchScroll || pendingSearchScroll !== searchTarget) return;
    const selector = `[data-entry-id="${CSS.escape(pendingSearchScroll.entryId)}"]`;
    const element = scrollContainerRef.current?.querySelector<HTMLElement>(searchMessage?.role === "user" ? selector : `${selector} [data-search-target]`);
    if (element) {
      // A hit inside open Process details lands below their stuck header, not under it.
      const processHeader = element.closest("[data-process-details]")?.querySelector<HTMLElement>("[data-process-header]");
      scrollToMessage(element, 16 + (processHeader?.offsetHeight ?? 0));
      element.animate([
        { backgroundColor: "var(--bg-selected)" },
        { backgroundColor: "transparent" },
      ], { duration: 2500 });
    }
    setPendingSearchScroll(null);
    onSearchTargetHandled?.(pendingSearchScroll);
  }, [pendingSearchScroll, searchTarget, searchMessage, scrollContainerRef, scrollToMessage, onSearchTargetHandled]);

  // IntersectionObserver on the sentinel div at the top of the message list.
  // When it becomes visible, load the next page of older messages.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!sentinel || !container) return;
    const observer = new IntersectionObserver(
      (entries) => onHistorySentinel(entries, {
        loadingOlderRef,
        captureScrollAnchor: captureAnchor,
        requestedCursorRef,
        hasEarlierMessages: hasEarlierMessages && !sideHistory.collapsed,
        historyCursor,
        sessionId: () => session?.id ?? sessionIdRef.current,
        setVisibleCount,
        loadOlderPage,
      }),
      { root: container, threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [sentinel, visibleCount, historyCursor, hasEarlierMessages, sideHistory.collapsed, session, loadOlderPage, sessionIdRef, scrollContainerRef, captureAnchor]);

  // Keep the rendered window at least as large as what's loaded, so prepended
  // (older) pages stay visible instead of being sliced off the top. A layout
  // effect: passive, the browser would paint the page standing at the top for a
  // frame before the restore below pulled it back.
  useLayoutEffect(() => {
    setVisibleCount((current) => Math.max(current, messages.length));
  }, [messages.length]);

  // A page landing (the cursor moves) or the window widening puts the reader
  // back where they were, before paint: moving the scroll after the rows above
  // them have been painted is the jump itself. The landing itself must restore,
  // not only the window's growth: a window wider than the loaded messages lands
  // pages without growing. A landing whose rows are still sliced off widens the
  // window in the next commit, so the anchor stays until it does.
  const windowHoldsLoaded = visibleCount >= messages.length;
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor) return;
    const container = scrollContainerRef.current;
    const rows = transcriptRowsRef.current;
    if (!container || !rows) return;
    restoreScrollAnchor(container, rows, anchor);
    if (windowHoldsLoaded) scrollAnchorRef.current = null;
  }, [historyCursor, visibleCount, showSideContext, windowHoldsLoaded, scrollContainerRef]);

  // While a page is in flight, follow the reader's own scrolling: note the row
  // they are on now, so the landing holds that one and not the row that was at
  // the top when the sentinel showed. Keyed on the sentinel (present whenever a
  // landing can be pending), so the listener attaches once its container has
  // rendered.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const track = () => {
      if (scrollAnchorRef.current) captureAnchor();
    };
    container.addEventListener("scroll", track, { passive: true });
    return () => container.removeEventListener("scroll", track);
  }, [sentinel, scrollContainerRef, session?.id, captureAnchor]);
  // A pending anchor belongs to the session whose page was in flight.
  useEffect(() => {
    scrollAnchorRef.current = null;
  }, [session?.id]);
  // Session stats for the toolbar's usage and Session info.
  // Compare scalar fields to avoid loops from new object identity each render.
  const statsKey = sessionStats
    ? [
      sessionStats.sessionId,
      sessionStats.sessionFile ?? "",
      sessionStats.sessionName ?? "",
      sessionStats.userMessages,
      sessionStats.assistantMessages,
      sessionStats.toolCalls,
      sessionStats.toolResults,
      sessionStats.totalMessages,
      sessionStats.tokens.input,
      sessionStats.tokens.output,
      sessionStats.tokens.cacheRead,
      sessionStats.tokens.cacheWrite,
      sessionStats.tokens.total,
      sessionStats.cost ?? 0,
      sessionStats.totalActiveMs ?? 0,
    ].join("|")
    : null;
  const sessionStatsRef = useRef(sessionStats);
  sessionStatsRef.current = sessionStats;
  useEffect(() => {
    toolbarFeed.set({ sessionStats: sessionStatsRef.current });
  }, [statsKey, toolbarFeed]);

  // Context usage, for the toolbar as well.
  const ctxKey = contextUsage
    ? `${contextUsage.percent ?? "null"}|${contextUsage.contextWindow}|${contextUsage.tokens ?? "null"}`
    : null;
  const contextUsageRef = useRef(contextUsage);
  contextUsageRef.current = contextUsage;
  useEffect(() => {
    toolbarFeed.set({ contextUsage: contextUsageRef.current });
  }, [ctxKey, toolbarFeed]);

  // Images attach to the prompt; other files and folders are uploaded into the
  // working directory and mentioned (lib/chat-drop.ts). The composer's attach
  // button takes the same path, for phones that cannot drop files.
  const dropTarget = useMemo<ChatDropTarget>(() => ({
    cwd: session?.cwd ?? newSessionCwd,
    composerRef: chatInputRef,
    addNotice,
    t,
    onFilesUploaded,
  }), [addNotice, chatInputRef, newSessionCwd, onFilesUploaded, session?.cwd, t]);

  const onDrop = useCallback((items: DroppedItem[], session?: SessionReferenceTarget, mention?: string) => {
    dropIntoChat(items, dropTarget, session, mention);
  }, [dropTarget]);

  const onAttachFiles = useCallback((files: File[]) => {
    attachFilesToChat(files, dropTarget);
  }, [dropTarget]);

  const { isDragOver, handleDragEnter, handleDragOver, handleDragLeave, handleDrop } = useDragDrop(onDrop);

  const displayMessages = useMemo(
    () => (sideHistory.displayOffset > 0 ? messages.slice(sideHistory.displayOffset) : messages),
    [messages, sideHistory.displayOffset],
  );
  // While a run goes, an extension message that opened it anchors its turn before the reply lands.
  const openTail = agentRunning || isStreaming;
  const turnAnchors = useMemo(() => getTurnAnchors(displayMessages, { openTail }), [displayMessages, openTail]);
  // pi's entry labels on the messages they mark (lib/entry-labels.ts): a mark above each in the transcript, and on its turn in the minimap.
  const sessionLabels = sessionData?.labels;
  const messageLabels = useMemo(() => labelsByMessage(messages, entryIds, sessionLabels), [messages, entryIds, sessionLabels]);
  const displayMessageLabels = useMemo(
    () => (messageLabels && sideHistory.displayOffset > 0 ? messageLabels.slice(sideHistory.displayOffset) : messageLabels),
    [messageLabels, sideHistory.displayOffset],
  );
  const turnRefCount = displayMessages.reduce((count, message, idx) => count + (hasTurnRef(message, turnAnchors[idx]) ? 1 : 0), 0);
  // Stable Map identity: `messages` doesn't change during streaming updates
  // (the streaming message lives in streamingStore), so memoized MessageViews
  // skip re-rendering on every message_update event. An inline `new Map()`
  // here used to defeat MessageView's memo() on each streamed chunk.
  const toolResultsMap = useMemo(() => {
    const map = new Map(activeToolResults);
    for (const msg of messages) {
      if (msg.role === "toolResult") {
        map.set((msg as ToolResultMessage).toolCallId, msg as ToolResultMessage);
      }
    }
    return map;
  }, [activeToolResults, messages]);
  // Same idea for the copies a grouped turn passes MessageView (see getFinalAnswerViews).
  const finalAnswerViewCache = useMemo(() => new WeakMap<AssistantMessage, FinalAnswerViews>(), []);
  const inputHistory = useMemo(() => {
    const seen = new Set<string>();
    const history: string[] = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const text = getUserInputText(messages[i]);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      history.push(text);
      if (history.length >= 50) break;
    }
    return history.reverse();
  }, [messages]);
  const messageRefs = useMessageRefs(turnRefCount);
  const revealHistoryForMinimap = useCallback(() => {
    setVisibleCount((current) => Math.max(current, messages.length * 2));
  }, [messages.length]);
  const visibleEarlierTurnCount = sideHistory.collapsed ? 0 : earlierTurnCount;
  const hasTurns = minimapHasRows(turnAnchors.filter(Boolean).length, visibleEarlierTurnCount);
  useEffect(() => {
    toolbarFeed.set({ hasTurns });
  }, [hasTurns, toolbarFeed]);

  const isEmptyNew = isNew && messages.length === 0 && !isStreaming && !sessionBusy;
  // While no model is available the fresh page is "Get started" at its model step, in place of the
  // brand and composer. Until this folder's list answers, the page's last answer stands in, so a
  // user with no model never sees the composer flash before the providers.
  const [expectsNoModels] = useState(lastSeenNoModels);
  const noModelsListed = showsModelOnboarding({ modelsListed, modelCount: modelList.length, modelError, missingCwd });
  useEffect(() => {
    if (modelsListed) recordModelAvailability(noModelsListed);
  }, [modelsListed, noModelsListed]);
  const offerProviders = isEmptyNew && Boolean(onOpenSettings) && showsModelOnboarding({
    modelsListed, modelCount: modelList.length, modelError, missingCwd, expectsNone: expectsNoModels,
  });
  useScrollbarVisibility(scrollContainerRef, Boolean(session?.id) || !isEmptyNew);
  // The transcript reserves its scrollbar's room on the right (scrollbar-gutter:
  // stable), so its column centres in a box that much narrower than the
  // composer's. Its width depends on the browser (Chromium's styled 10px, 6px
  // on a coarse pointer, Firefox's native one, which zoom resizes, none for an
  // overlay scrollbar), so it is measured into --chat-scrollbar for the
  // composer and the scroll-to-bottom button to centre on the same box (#1991).
  // The container has no side padding or border: its border box less its
  // content box is the gutter, fractional where zoom makes it so.
  const chatRootRef = useRef<HTMLDivElement | null>(null);
  const transcriptShown = !loading && !error && !isEmptyNew;
  const showsMinimapRail = !isMobile && !isEmptyNew;
  useLayoutEffect(() => {
    const root = chatRootRef.current;
    const container = scrollContainerRef.current;
    if (!transcriptShown || !root || !container || typeof ResizeObserver === "undefined") return;
    let width: string | null = null;
    const observer = new ResizeObserver(([entry]) => {
      const border = entry?.borderBoxSize?.[0]?.inlineSize;
      const content = entry?.contentBoxSize?.[0]?.inlineSize;
      // A hidden tab has no box to measure; keep the last width.
      if (!border || content === undefined) return;
      const next = `${Math.max(0, border - content)}px`;
      if (next === width) return;
      width = next;
      root.style.setProperty("--chat-scrollbar", next);
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--chat-scrollbar");
    };
  }, [scrollContainerRef, transcriptShown]);
  const messageCwd = session?.cwd ?? newSessionCwd ?? undefined;
  const webCardSessionId = session?.id;
  const webCards = useWebCards(webCardSessionId, messageCwd, webCardsRevision);
  const webCardContext = useMemo<WebCardContextValue | null>(() => (
    webCardSessionId && messageCwd && webCards.size > 0
      ? { sessionId: webCardSessionId, cwd: messageCwd, cards: webCards, waits: webCardWaits, answer: answerWebCard, fallBack: fallBackWebCard }
      : null
  ), [answerWebCard, fallBackWebCard, messageCwd, webCardSessionId, webCardWaits, webCards]);
  const promptAnchorSpacerRef = useRef<HTMLDivElement | null>(null);
  const promptAnchorSpacerHeightRef = useRef(0);
  const promptAnchorMeasureFrameRef = useRef<number | null>(null);
  const promptAnchorAdjustmentDoneRef = useRef(false);
  const promptAnchorUpdateRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const spacer = promptAnchorSpacerRef.current;
    if (!agentRunning || !promptAnchorActive) {
      promptAnchorUpdateRef.current = null;
      promptAnchorSpacerHeightRef.current = 0;
      promptAnchorAdjustmentDoneRef.current = false;
      if (spacer) spacer.style.height = "";
      return;
    }

    const container = scrollContainerRef.current;
    const messageContent = messageContentRef.current;
    const userMessage = lastUserMsgRef.current;
    if (!container || !messageContent || !userMessage || !spacer) return;

    let disposed = false;
    const updatePromptAnchorSpacer = () => {
      if (
        disposed
        || scrollContainerRef.current !== container
        || messageContentRef.current !== messageContent
        || lastUserMsgRef.current !== userMessage
        || promptAnchorSpacerRef.current !== spacer
      ) return;

      const containerTop = container.getBoundingClientRect().top;
      const userMessageTop = userMessage.getBoundingClientRect().top
        - containerTop
        + container.scrollTop;
      const targetTop = Math.max(0, userMessageTop - 16);
      const contentEnd = spacer.getBoundingClientRect().top
        - containerTop
        + container.scrollTop;
      const nextPromptAnchorSpacerHeight = getPromptAnchorSpacerHeight(
        targetTop,
        contentEnd,
        container.clientHeight,
      );

      const isInitialMeasurement = !promptAnchorAdjustmentDoneRef.current;
      const needsInitialAdjustment = isInitialMeasurement
        && nextPromptAnchorSpacerHeight > 0;
      if (isInitialMeasurement) promptAnchorAdjustmentDoneRef.current = true;
      if (nextPromptAnchorSpacerHeight === promptAnchorSpacerHeightRef.current) return;

      promptAnchorSpacerHeightRef.current = nextPromptAnchorSpacerHeight;
      spacer.style.height = nextPromptAnchorSpacerHeight > 0
        ? `${nextPromptAnchorSpacerHeight}px`
        : "";
      if (needsInitialAdjustment) scrollUserMsgToTop();
    };

    promptAnchorUpdateRef.current = updatePromptAnchorSpacer;
    const schedulePromptAnchorMeasure = () => {
      if (disposed || promptAnchorMeasureFrameRef.current !== null) return;
      promptAnchorMeasureFrameRef.current = requestAnimationFrame(() => {
        promptAnchorMeasureFrameRef.current = null;
        updatePromptAnchorSpacer();
      });
    };

    updatePromptAnchorSpacer();
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(schedulePromptAnchorMeasure);
    observer?.observe(container);
    observer?.observe(messageContent);
    observer?.observe(userMessage);
    return () => {
      disposed = true;
      if (promptAnchorUpdateRef.current === updatePromptAnchorSpacer) {
        promptAnchorUpdateRef.current = null;
      }
      observer?.disconnect();
      if (promptAnchorMeasureFrameRef.current !== null) {
        cancelAnimationFrame(promptAnchorMeasureFrameRef.current);
        promptAnchorMeasureFrameRef.current = null;
      }
    };
  }, [
    agentRunning,
    lastUserMsgRef,
    messages.length,
    promptAnchorActive,
    scrollContainerRef,
    scrollUserMsgToTop,
  ]);

  // Each streamed chunk StreamingReply commits, and the bubble coming and going.
  const updatePromptAnchor = useCallback(() => {
    promptAnchorUpdateRef.current?.();
  }, []);
  useLayoutEffect(updatePromptAnchor, [isStreaming, hasStreamingContent, updatePromptAnchor]);

  const availableThinkingLevels = displayModelValue
    ? (modelThinkingLevels[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const currentThinkingLevelMap = displayModelValue
    ? (modelThinkingLevelMaps[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  // Nothing can be sent without a model: while the providers show, they are the page's one step.
  const chatInputElement = offerProviders ? null : (
    <ChatInput
      ref={chatInputRef}
      onSend={handleSend}
      onAbort={handleAbort}
      onScrollTranscript={isEmptyNew ? undefined : scrollByPage}
      onSideChat={onSideSession && !isHiddenRelation(session?.relation) ? askInSideChat : undefined}
      onSteer={agentRunning ? handleSteer : undefined}
      onFollowUp={agentRunning ? handleFollowUp : undefined}
      onPromptWithStreamingBehavior={agentRunning ? handlePromptWithStreamingBehavior : undefined}
      isStreaming={sessionBusy}
      model={displayModelValue}
      isAutoModelSelection={isAutoModelSelection}
      modelNames={modelNames}
      modelList={modelList}
      modelError={modelError}
      missingCwd={missingCwd}
      onForkMissingCwd={canForkMissingCwd ? openForkPicker : undefined}
      modelScopeWarnings={modelScopeWarnings}
      allModelList={allModelList}
      onLoadAllModels={isModelScopeActive ? loadAllModels : undefined}
      onModelChange={handleModelChange}
      modelSwitching={modelSwitching}
      defaultModel={defaultModel}
      onSetDefaultModel={handleSetDefaultModel}
      onCompact={session || isNew ? handleCompact : undefined}
      onAbortCompaction={handleAbortCompaction}
      isCompacting={isCompacting}
      compactError={compactError}
      onDismissCompactError={dismissCompactError}
      compactResult={compactResult}
      toolPreset={toolPreset}
      onToolPresetChange={(session && !isHiddenRelation(session.relation)) || isNew ? handleToolPresetChange : undefined}
      thinkingLevel={thinkingLevel}
      isAutoThinkingSelection={isAutoThinkingSelection}
      onThinkingLevelChange={session || isNew ? handleThinkingLevelChange : undefined}
      availableThinkingLevels={availableThinkingLevels}
      thinkingLevelMap={currentThinkingLevelMap}
      savedDefaultThinkingLevel={savedDefaultThinkingLevel}
      onSetDefaultThinkingLevel={session || isNew ? handleSetDefaultThinkingLevel : undefined}
      retryInfo={retryInfo}
      queuedMessages={queuedMessages}
      inputHistory={inputHistory}
      onRecallQueue={handleRecallQueue}
      slashCommands={slashCommands}
      slashCommandsLoading={slashCommandsLoading}
      onLoadSlashCommands={loadSlashCommands}
      onGetArgumentCompletions={requestArgumentCompletions}
      extensionUiOpen={Boolean(extensionDialog || extensionCustomUi)}
      extensionUiWaiting={extensionUiWaiting}
      awaitsAnswer={awaitsAnswer}
      onBuiltinCommand={handleBuiltinSlashCommand}
      soundEnabled={soundEnabled}
      onSoundToggle={onSoundToggle}
      onAudioUnlock={unlockAudio}
      draftKey={session?.id ?? newSessionDraftKey ?? undefined}
      cwd={session?.cwd ?? newSessionCwd}
      onAttachFiles={onAttachFiles}
    />
  );

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-text-muted">
         {t("chat.loadingSession")}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center text-red-400">
        {error}
      </div>
    );
  }

  // Set by the live folded branch while rendering the transcript below: the streaming
  // reply then draws only its answer text (thinking is in the lines and steps tab).
  let foldedLiveRun = false;

  return (
    <WebCardContext.Provider value={webCardContext}>
    <div
      ref={chatRootRef}
      className="chat-content relative flex h-full min-w-0 flex-col overflow-hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex animate-[drop-zone-in_0.15s_ease_both] motion-reduce:animate-none items-center justify-center bg-[rgba(37,99,235,0.06)] backdrop-blur-[1px]">
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {[0, 0.8, 1.6].map((delay) => (
              <div
                key={delay}
                className="absolute h-[720px] w-[720px] rounded-full border-[1.5px] border-solid border-[rgba(37,99,235,0.5)] animate-[drop-ripple_2.4s_ease-out_infinite_backwards] motion-reduce:hidden"
                style={{ transformOrigin: "center", animationDelay: `${delay}s` }}
              />
            ))}
          </div>
          <svg
            width="280" height="280" viewBox="0 0 140 140" fill="none" xmlns="http://www.w3.org/2000/svg"
            className="drop-shadow-[0_6px_18px_rgba(37,99,235,0.18)]"
          >
            <rect x="28" y="44" width="84" height="60" rx="8" fill="rgba(37,99,235,0.08)" stroke="rgba(37,99,235,0.50)" strokeWidth="1.8"/>
            <path d="M36 100 L54 72 L68 88 L80 74 L104 100Z" fill="rgba(37,99,235,0.16)" stroke="rgba(37,99,235,0.40)" strokeWidth="1.4" strokeLinejoin="round"/>
            <circle cx="96" cy="58" r="8" fill="rgba(37,99,235,0.22)" stroke="rgba(37,99,235,0.55)" strokeWidth="1.6"/>
            <g stroke="rgba(37,99,235,0.45)" strokeWidth="1.4" strokeLinecap="round">
              <line x1="96" y1="46" x2="96" y2="43"/>
              <line x1="96" y1="70" x2="96" y2="73"/>
              <line x1="84" y1="58" x2="81" y2="58"/>
              <line x1="108" y1="58" x2="111" y2="58"/>
              <line x1="87.5" y1="49.5" x2="85.4" y2="47.4"/>
              <line x1="104.5" y1="66.5" x2="106.6" y2="68.6"/>
              <line x1="104.5" y1="49.5" x2="106.6" y2="47.4"/>
              <line x1="87.5" y1="66.5" x2="85.4" y2="68.6"/>
            </g>
          </svg>
        </div>
      )}

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Inside the transcript's box, not the whole column: the shelf ends
            above the composer and scrolls there instead of covering it (#1780). */}
        <div
          style={{
            position: "absolute",
            top: 12,
            bottom: 12,
            left: 0,
            right: isMobile ? 0 : CHAT_MINIMAP_WIDTH,
            zIndex: 40,
            display: "flex",
            // Toasts live in the top-right corner
            justifyContent: "flex-end",
            alignItems: "flex-start",
            padding: `0 ${CHAT_COLUMN_PADDING}px`,
            pointerEvents: "none",
          }}
        >
          <NoticeShelf notices={notices} floating onPauseChange={setNoticePaused} onClose={dismissNotice} closeLabel={t("chat.close")} />
        </div>
        {extensionDialog && (
          <ExtensionDialog key={extensionDialog.id} request={extensionDialog} waitingCount={waitingExtensionDialogCount} onRespond={respondToExtensionUi} />
        )}
        {extensionCustomUi && (
          <ExtensionCustomPanel
            key={extensionCustomUi.id}
            request={extensionCustomUi}
            waitingCount={waitingExtensionCustomUiCount}
            onInput={sendExtensionCustomInput}
            onResize={resizeExtensionCustomUi}
            card={commandSessionId && showsPluginUiCard(extensionCustomUi, webCardFallbacks)
              ? { sessionId: commandSessionId, onAnswer: answerWebCard, onMessage: messageWebCard, onFallBack: fallBackWebCard }
              : null}
          />
        )}
        {!isEmptyNew && <>
        <div
          ref={scrollContainerRef}
          data-chat-scroll=""
          // The message list is the one place long output has to be dragged through,
          // so it shows its scrollbar instead of hiding it behind the minimap (#788).
          // A stable gutter keeps the centred column from shifting when a short
          // session grows past one screen. Process details' sticky header offsets `pt-4`.
          className="scrollbar-subtle min-w-0 flex-1 overflow-x-hidden overflow-y-auto pt-4 [scrollbar-gutter:stable]"
          style={{ visibility: pendingScrollRestore ? "hidden" : undefined }}
        >
          <div style={{ minWidth: 0, padding: `0 ${CHAT_COLUMN_PADDING}px` }}>
            <div ref={messageContentRef} className="chat-transcript" style={{ width: "100%", minWidth: 0, maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto" }}>
            {/* An extension's header stands where pi's does: above the session's first message. */}
            {!hasEarlierMessages && !sideHistory.collapsed && <ExtensionHeader lines={extensionHeader} />}
            {(() => {
              const displayOffset = sideHistory.displayOffset;
              const isAnchor = (idx: number) => idx >= displayOffset && Boolean(turnAnchors[idx - displayOffset]);
              let lastUserIdx = -1;
              for (let i = messages.length - 1; i >= displayOffset; i--) {
                if (messages[i].role === "user" && !isHiddenMessage(messages[i])) { lastUserIdx = i; break; }
              }
              // Anchor for live-tail detection. A compaction summary or subagent
              // completion can sit after the last user message and own the
              // still-streaming segment. lastUserIdx stays the scroll target.
              let lastAnchorIdx = -1;
              for (let i = messages.length - 1; i >= displayOffset; i--) {
                if (isAnchor(i)) { lastAnchorIdx = i; break; }
              }

              const visibleRefIndexByMessage = new Map<number, number>();
              let refIdx = 0;
              for (let idx = displayOffset; idx < messages.length; idx++) {
                if (hasTurnRef(messages[idx], isAnchor(idx))) {
                  visibleRefIndexByMessage.set(idx, refIdx++);
                }
              }

              const attachVisibleRef = (idx: number, refIndex: number) => (el: HTMLDivElement | null) => {
                messageRefs.current[refIndex] = el;
                if (idx === lastUserIdx) { (lastUserMsgRef as { current: HTMLDivElement | null }).current = el; }
              };

              const renderMessage = (idx: number, options: { attachRef?: boolean; keyPrefix?: string; messageOverride?: AgentMessage; showTimestamp?: boolean; writtenFiles?: WrittenFile[]; recoverTruncation?: boolean; turnDurationMs?: number; withNotices?: boolean; withLabels?: boolean } = {}): ReactNode => {
                const msg = options.messageOverride ?? messages[idx];
                if (msg.role === "custom" && msg.customType === SIDE_BOUNDARY_MESSAGE_TYPE) {
                  return (
                    <SideChatDivider
                      key="side-chat-divider"
                      hasInherited={sideHistory.hasInherited}
                      expanded={!sideHistory.collapsed}
                      onToggle={toggleSideContext}
                    />
                  );
                }
                if (isHiddenMessage(msg)) return null;
                // pi's notices.* (#1265): read from the stored message, not a turn view's copy.
                const notices = options.withNotices === false ? [] : getTranscriptNotices(messages[idx]);
                const isVisible = hasTurnRef(msg, isAnchor(idx));
                const currentRefIdx = visibleRefIndexByMessage.get(idx);
                const keyPrefix = options.keyPrefix ?? "message";
                // Not the entry id alone: a message sent or streamed in this run
                // gets its id only when the file is read again (#1184).
                const messageKey = messageKeys[idx];
                let showTimestamp = false;
                if (msg.role === "assistant") {
                  showTimestamp = true;
                  for (let j = idx + 1; j < messages.length; j++) {
                    if (isAnchor(j)) break;
                    if (messages[j].role === "assistant") { showTimestamp = false; break; }
                  }
                  // Hide on the currently-streaming tail (the streaming bubble owns the live timestamp)
                  if (showTimestamp && isStreaming && idx === messages.length - 1) {
                    showTimestamp = false;
                  }
                }
                if (options.showTimestamp !== undefined) showTimestamp = options.showTimestamp;
                // A prompt sent during the run: its entry id, for New session only (#1746).
                const liveEntryId = entryIds[idx] === undefined ? liveUserEntryIds.get(messages[idx]) : undefined;
                const view = (
                  <MessageView
                    key={`${keyPrefix}-view-${messageKey}`}
                    message={msg}
                    toolResults={toolResultsMap}
                    toolClocks={toolClocks}
                    modelNames={modelNames}
                    cwd={messageCwd}
                    onOpenFile={onOpenFile}
                    onOpenSubagent={onOpenSubagent}
                    entryId={entryIds[idx]}
                    searchBlock={entryIds[idx] === pendingSearchScroll?.entryId ? searchBlock : undefined}
                    onFork={bashRunning || isNew ? undefined : forkFromMessage}
                    forkEntryId={liveEntryId}
                    forking={forkingEntryId === (entryIds[idx] ?? liveEntryId)}
                    onEditContent={sessionBusy ? undefined : handleEditContent}
                    onCancelEdit={cancelEdit}
                    isEditing={editEntryId === entryIds[idx]}
                    showTimestamp={showTimestamp}
                    prevTimestamp={idx > 0 ? (messages[idx - 1] as AgentMessage & { timestamp?: number }).timestamp : undefined}
                    sessionId={session?.id ?? sessionIdRef.current ?? undefined}
                    writtenFiles={options.writtenFiles}
                    turnDurationMs={options.turnDurationMs}
                    onCompact={options.recoverTruncation ? handleCompact : undefined}
                    isCompacting={options.recoverTruncation ? isCompacting : undefined}
                    compactError={options.recoverTruncation ? compactError : undefined}
                  />
                );
                const noticeLines = notices.length > 0 ? <TranscriptNoticeLines key={`${keyPrefix}-notices-${messageKey}`} notices={notices} /> : null;
                const labels = options.withLabels === false ? undefined : messageLabels?.[idx];
                const labelMark = labels ? <EntryLabelMark key={`${keyPrefix}-labels-${messageKey}`} labels={labels} align={msg.role === "user" ? "end" : "start"} /> : null;
                // One shape with or without notices, so lines arriving on a reload do not remount the view.
                if (!isVisible || currentRefIdx === undefined) return <Fragment key={`${keyPrefix}-${messageKey}`}>{labelMark}{view}{noticeLines}</Fragment>;
                return (
                  <div key={`${keyPrefix}-${messageKey}`} data-entry-id={entryIds[idx]} ref={options.attachRef === false ? undefined : attachVisibleRef(idx, currentRefIdx)}>
                    {labelMark}
                    {view}
                    {noticeLines}
                  </div>
                );
              };

              const rendered: ReactNode[] = [];
              stepsTurnsRef.current = [];
              for (let idx = displayOffset; idx < messages.length;) {
                const hasAnchor = isAnchor(idx);
                if (!hasAnchor && (idx !== 0 || idx === sideHistory.boundaryIndex)) {
                  rendered.push(renderMessage(idx));
                  idx += 1;
                  continue;
                }

                // The first history page starts at a fixed entry count, so a turn
                // longer than that page begins without its anchor. Group the
                // leading segment anyway instead of flattening the whole turn.
                const userIdx = hasAnchor ? idx : -1;
                const groupStartIdx = hasAnchor ? idx : 0;
                let endIdx = idx + 1;
                while (endIdx < messages.length && !isAnchor(endIdx)) endIdx += 1;

                const isLiveTail = (sessionBusy || isStreaming) && endIdx === messages.length && userIdx === lastAnchorIdx;
                // A send already has an anchor. Don't wait for the first assistant message
                // before showing the waiting state and folding the streaming thought.
                if (isLiveTail && stepsInPanel && openTail) {
                  // Panel mode folds a running turn too: its finished steps go under one
                  // line while the reply streams below, live in the steps tab.
                  const firstProcessIdx = hasAnchor ? userIdx + 1 : groupStartIdx;
                  const liveProcessViews: ReactNode[] = [];
                  let liveMessageCount = 0;
                  let liveToolCount = 0;
                  let liveRefIdx: number | undefined;
                  const liveLabels: string[] = [];
                  for (let processIdx = firstProcessIdx; processIdx < endIdx; processIdx++) {
                    const processMessage = messages[processIdx];
                    if (processMessage.role === "custom") {
                      if (isHiddenCustomMessage(processMessage)) continue;
                      liveMessageCount += 1;
                      liveLabels.push(...(messageLabels?.[processIdx] ?? []));
                      liveProcessViews.push(renderMessage(processIdx, { attachRef: false, keyPrefix: "process", withLabels: false }));
                      continue;
                    }
                    if (processMessage.role !== "assistant") {
                      liveLabels.push(...(messageLabels?.[processIdx] ?? []));
                      continue;
                    }
                    const blocks = getDisplayableAssistantBlocks(processMessage);
                    if (blocks.length === 0) {
                      const notices = getTranscriptNotices(processMessage);
                      if (notices.length > 0) liveProcessViews.push(<TranscriptNoticeLines key={`process-notices-${messageKeys[processIdx]}`} notices={notices} />);
                      continue;
                    }
                    liveRefIdx ??= visibleRefIndexByMessage.get(processIdx);
                    liveToolCount += countToolCallBlocks(blocks);
                    liveMessageCount += 1;
                    liveProcessViews.push(renderMessage(processIdx, {
                      attachRef: false,
                      keyPrefix: "process",
                      showTimestamp: false,
                      withNotices: true,
                      withLabels: false,
                    }));
                  }
                  if (hasAnchor) rendered.push(renderMessage(userIdx));
                  const liveLabelsMark = liveLabels.length > 0
                    ? <EntryLabelMark key={`process-labels-${messageKeys[groupStartIdx]}`} labels={liveLabels} align="start" />
                    : null;
                  const liveTurnId = entryIds[hasAnchor ? userIdx : groupStartIdx] ?? messageKeys[hasAnchor ? userIdx : groupStartIdx] ?? `turn:${groupStartIdx}`;
                  const liveFoldedMessages = messages.slice(firstProcessIdx, endIdx);
                  const liveCost = sumCost(liveFoldedMessages);
                  const runningToolIds = new Set(agentPhase?.kind === "running_tools" ? agentPhase.tools.map((tool) => tool.id) : []);
                  const liveStep = currentRunStep(messages, firstProcessIdx, endIdx, runningToolIds);
                  const thinking = liveStep.key === "chat.stepWorking" && hasStreamingContent
                    && getStreamingMessage()?.content.some((block) => block.type === "thinking");
                  const liveStatus = thinking ? t("chat.thinking") : t(liveStep.key, liveStep.detail !== undefined ? { detail: liveStep.detail } : undefined);
                  const liveThought = newestThoughtText(messages, firstProcessIdx, endIdx);
                  const liveAnchorIdx = hasAnchor ? userIdx : groupStartIdx;
                  const liveStartedAt = recordedMs(messages[liveAnchorIdx]?.timestamp) ?? recordedMs(messages[firstProcessIdx]?.timestamp);
                  foldedLiveRun = true;
                  rendered.push(
                    <div
                      key={`process-group-${messageKeys[groupStartIdx]}`}
                      ref={liveRefIdx === undefined ? undefined : (el) => { messageRefs.current[liveRefIdx] = el; }}
                    >
                      {liveLabelsMark}
                      <ProcessDetailsGroup key="running" messageCount={liveMessageCount} toolCallCount={liveToolCount} cost={liveCost} defaultExpanded={false} running status={liveStatus} startedAt={liveStartedAt} panelOpen={visibleStepsTurnId === liveTurnId} onOpen={() => onOpenProcessSteps?.(liveTurnId)}>
                        {liveProcessViews}
                      </ProcessDetailsGroup>
                      <RunThoughtPreview store={streamingStore} committedThought={liveThought} />
                    </div>,
                  );
                  stepsTurnsRef.current.push({
                    id: liveTurnId,
                    label: hasAnchor ? stepsTurnLabel(messages[userIdx]) : "",
                    messageCount: liveMessageCount,
                    toolCallCount: liveToolCount,
                    cost: liveCost,
                    running: true,
                    content: liveProcessViews,
                    streamingStore,
                  });
                  idx = endIdx;
                  continue;
                }

                const finalAssistantIdx = isLiveTail ? -1 : findFinalAssistantIndex(messages, userIdx, endIdx, stepsInPanel);
                if (finalAssistantIdx === -1) {
                  for (let renderIdx = groupStartIdx; renderIdx < endIdx; renderIdx++) {
                    rendered.push(renderMessage(renderIdx));
                  }
                  idx = endIdx;
                  continue;
                }
                if (hasAnchor) rendered.push(renderMessage(userIdx));

                // A leading segment without its anchor has no start time, and neither has the bubble a
                // send shows at once: it carries the browser's clock, not pi's, until the reload after
                // the run brings the session file's entry (the only kind with an entry id).
                const turnDurationMs = hasAnchor && entryIds[userIdx] ? getTurnDurationMs(messages, userIdx, endIdx) : undefined;

                const storedFinalMessage = messages[finalAssistantIdx] as AssistantMessage;
                const finalViews = getFinalAnswerViews(finalAnswerViewCache, storedFinalMessage);
                const finalAnswerMessage = finalViews.answer;

                const processViews: ReactNode[] = [];
                // processViews also holds the notice lines of steps that show nothing else.
                let processMessageCount = 0;
                let processToolCount = 0;
                let processRefIdx: number | undefined;
                let revealProcess = false;
                // The steps' labels show above the fold, folded or not; the final message's go above its answer.
                const processLabels: string[] = [];

                for (let processIdx = userIdx + 1; processIdx <= finalAssistantIdx; processIdx++) {
                  const processMessage = messages[processIdx];
                  if (processMessage.role === "custom") {
                    // Not counted either: a turn whose only extra is a hidden message has no process details.
                    if (isHiddenCustomMessage(processMessage)) continue;
                    revealProcess ||= Boolean(pendingSearchScroll && pendingSearchScroll.entryId === entryIds[processIdx]);
                    processMessageCount += 1;
                    processLabels.push(...(messageLabels?.[processIdx] ?? []));
                    processViews.push(renderMessage(processIdx, { attachRef: false, keyPrefix: "process", withLabels: false }));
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
                  processRefIdx ??= visibleRefIndexByMessage.get(processIdx);
                  processToolCount += countToolCallBlocks(blocks);
                  processMessageCount += 1;
                  revealProcess ||= Boolean(pendingSearchScroll && entryIds[processIdx] === pendingSearchScroll.entryId && (!searchBlock || blocks.includes(searchBlock)));
                  processViews.push(renderMessage(processIdx, {
                    attachRef: false,
                    keyPrefix: "process",
                    messageOverride: message,
                    showTimestamp: false,
                    withNotices,
                    withLabels: false,
                  }));
                }

                const processLabelMark = processLabels.length > 0
                  ? <EntryLabelMark key={`process-labels-${messageKeys[groupStartIdx]}`} labels={processLabels} align="start" />
                  : null;
                // Only notice lines, from steps that show nothing else: no fold for them.
                if (processMessageCount === 0) {
                  if (processLabelMark) rendered.push(processLabelMark);
                  rendered.push(...processViews);
                } else if (processViews.length > 0) {
                  const answered = collapsesProcessDetails(finalAnswerMessage);
                  // The steps inside the fold: the final message's own notices and usage go under its answer.
                  const foldedMessages = messages.slice(userIdx + 1, finalAnswerMessage ? finalAssistantIdx : finalAssistantIdx + 1);
                  const foldedCost = sumCost(foldedMessages);
                  const foldedCacheMisses = summarizeCacheMisses(foldedMessages);
                  const stepAnchorIdx = hasAnchor ? userIdx : groupStartIdx;
                  const stepTurnId = stepsInPanel
                    ? (entryIds[stepAnchorIdx] ?? messageKeys[stepAnchorIdx] ?? `turn:${groupStartIdx}`)
                    : "";
                  if (stepsInPanel) {
                    stepsTurnsRef.current.push({
                      id: stepTurnId,
                      label: hasAnchor ? stepsTurnLabel(messages[userIdx]) : "",
                      messageCount: processMessageCount,
                      toolCallCount: processToolCount,
                      durationMs: turnDurationMs,
                      cost: foldedCost,
                      cacheMisses: foldedCacheMisses,
                      running: false,
                      content: processViews,
                    });
                  }
                  rendered.push(
                    <div
                      key={`process-group-${messageKeys[groupStartIdx]}`}
                      ref={processRefIdx === undefined ? undefined : (el) => { messageRefs.current[processRefIdx] = el; }}
                    >
                      {processLabelMark}
                      {/* Re-key on answer availability: useState reads defaultExpanded only
                          on mount, so a turn first rendered without an answer (expanded)
                          would otherwise stay open once its answer shows up, e.g. when
                          switching between an answered and an unanswered leaf of the same
                          turn. Manual toggles survive every other re-render. */}
                      <ProcessDetailsGroup key={answered ? "answered" : "unanswered"} messageCount={processMessageCount} toolCallCount={processToolCount} durationMs={turnDurationMs} cost={foldedCost} cacheMisses={foldedCacheMisses} defaultExpanded={!answered} reveal={revealProcess} panelOpen={visibleStepsTurnId === stepTurnId} onOpen={stepsInPanel && opensInSteps(finalAnswerMessage, storedFinalMessage) ? () => onOpenProcessSteps?.(stepTurnId) : undefined}>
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
                  for (let i = userIdx + 1; i <= finalAssistantIdx; i++) {
                    const m = messages[i];
                    if (m?.role === "assistant") {
                      for (const b of (m as AssistantMessage).content ?? []) turnContent.push(b);
                    }
                  }
                  const writtenFiles = keepWrittenFiles(finalViews, extractTurnWrittenFiles(turnContent, toolResultsMap, messageCwd));
                  rendered.push(renderMessage(finalAssistantIdx, {
                    messageOverride: finalAnswerMessage,
                    writtenFiles,
                    // Without process details the turn's time goes under the answer.
                    turnDurationMs: processViews.length === 0 ? turnDurationMs : undefined,
                    recoverTruncation: endIdx === messages.length && !isStreaming && !hasAssistantAnswer(finalAnswerMessage),
                  }));
                }
                for (let renderIdx = finalAssistantIdx + 1; renderIdx < endIdx; renderIdx++) {
                  rendered.push(renderMessage(renderIdx));
                }
                idx = endIdx;
              }
              const { startIndex } = getVisibleRenderWindow(rendered.length, visibleCount);
              const hasMore = startIndex > 0 || (!sideHistory.collapsed && hasEarlierMessages);
              return (
                <>
                  {hasMore && (
                     <div ref={setSentinel} className="py-3 text-center text-xs text-text-muted">
                       {t("chat.loadEarlier")}
                    </div>
                  )}
                  <div ref={attachTranscriptRows} className="transcript-rows">{rendered.slice(startIndex)}</div>
                </>
              );
            })()}
            {isStreaming && hasStreamingContent && (
              <StreamingReply store={streamingStore} onCommit={updatePromptAnchor} toolResults={toolResultsMap} modelNames={modelNames} cwd={messageCwd} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent} answersOnly={foldedLiveRun} />
            )}

            {(agentRunning || isCompacting) && !hasStreamingContent && (agentPhase || isCompacting) && !foldedLiveRun && (
              <div className="break-words py-2 text-[13px] text-text-muted">
                <span className="animate-[pulse_1.5s_infinite] motion-reduce:animate-none">{phaseLabel(agentPhase, t, isCompacting, (queuedMessages?.steering.length ?? 0) + (queuedMessages?.followUp.length ?? 0))}</span>
              </div>
            )}

            {bashRunning && !pendingBash && (
              <div className="py-2 text-[13px] text-text-muted">
                 <span className="animate-[pulse_1.5s_infinite] motion-reduce:animate-none">{t("chat.runningCommand")}</span>
              </div>
            )}

            {pendingBash && (
              <MessageView
                message={{
                  role: "bashExecution",
                  command: pendingBash.command,
                  output: "",
                  ...pendingBash.result,
                  excludeFromContext: pendingBash.excludeFromContext,
                  // Its own card: a later command's does not open because this one was opened.
                  timestamp: pendingBash.startedAt,
                } as BashExecutionMessage}
                sessionId={session?.id ?? sessionIdRef.current ?? undefined}
                onOpenSubagent={onOpenSubagent}
              />
            )}
            {pendingBash?.liveOutput && !pendingBash.result && (
              // Its last lines while it runs, at most as many rows once wrapped, as pi's
              // TUI previews a command: the box keeps the bottom rows, a long line's end.
              <div
                aria-live="off"
                className="rounded-md border border-border px-2.5 py-1.5 font-mono text-[12px] leading-[1.45] text-text-muted"
                style={{ marginTop: -2, background: "var(--tool-bg)" }}
              >
                <pre
                  className="m-0 flex flex-col justify-end overflow-hidden whitespace-pre-wrap break-words"
                  style={{ maxHeight: `${LIVE_OUTPUT_PREVIEW_LINES * 1.45}em` }}
                >
                  <span>{liveOutputPreview(pendingBash.liveOutput)}</span>
                </pre>
              </div>
            )}

            <div ref={promptAnchorSpacerRef} aria-hidden="true" />
            </div>
          </div>
        </div>
        {/* The minimap's room is kept while it hides (a transcript that does
            not scroll yet, a scroll restore): the column stays put when it
            shows, and the composer's 52px keeps matching it (#1991). The
            minimap itself is the chat's full-height rail below. */}
        {isMobile ? null : <div aria-hidden="true" style={{ width: CHAT_MINIMAP_WIDTH, flexShrink: 0 }} />}
        </>}
      </div>

      {quoteSelectionEnabled && (
        <QuoteSelectionPopover
          rootRef={messageContentRef}
          chatInputRef={chatInputRef}
          startSideChat={onSideSession && !isHiddenRelation(session?.relation) ? startSideChat : undefined}
        />
      )}

      <div className="relative flex min-h-0 flex-col">
        {!isEmptyNew && (
          <div
            style={{
              position: "absolute",
              bottom: "100%",
              left: 0,
              // Centred over the transcript's column: the minimap and the scrollbar's gutter stay out.
              right: `calc(${isMobile ? 0 : CHAT_MINIMAP_WIDTH}px + var(--chat-scrollbar, 0px))`,
              display: "flex",
              justifyContent: "center",
              paddingBottom: 10,
              pointerEvents: "none",
              zIndex: 20,
            }}
          >
            <button
              type="button"
              className={`chat-scroll-to-bottom${showScrollToBottom && !pendingScrollRestore ? " is-visible" : ""}`}
              title={t("chat.scrollToLatest")}
              aria-label={t("chat.scrollToLatest")}
              onClick={scrollToLatest}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5v14M5 12l7 7 7-7" />
              </svg>
            </button>
          </div>
        )}
        {/* The brand (the logo, "Pi Web" and its versions line), then the
            project/worktree row right above the composer, all on the
            composer's left edge (.new-session-brand, .new-session-meta and
            .new-session-context in app/globals.css; the side padding and
            width are inline here). */}
        {isEmptyNew && (
          <div className="new-session-hero" style={{ paddingLeft: 16, paddingRight: isMobile ? 16 : 52 }}>
            <div className="new-session-hero-inner" style={{ maxWidth: "var(--chat-content-max-width, 820px)" }}>
              {offerProviders ? (
                // "Get started" goes on here: the folder is picked, a model is the step left.
                <GetStarted
                  project={{ kind: "done", folder: newSessionContextBar }}
                  model={{ onOpenModelsSettings: (target) => onOpenSettings?.("models", target) }}
                />
              ) : (
                <>
                  <div className="new-session-brand">
                    <Image src="/icons/icon-192.png" width={40} height={40} alt="" priority className="new-session-logo" />
                    <div className="new-session-brand-text">
                      <span className="new-session-brand-name">Pi Web</span>
                      <span className="new-session-meta">
                        <span>web v{process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0"}</span>
                        <NewSessionUpdateLink label={(version) => t("appUpdate.releaseNotes", { version })} />
                        <span aria-hidden="true">·</span>
                        <span className="new-session-meta-pi">pi v{process.env.NEXT_PUBLIC_PI_VERSION ?? "0.0.0"}</span>
                      </span>
                    </div>
                  </div>
                  {newSessionContextBar}
                </>
              )}
            </div>
          </div>
        )}
        {chatInputElement}
        {/* The status shelf ends at the minimap's rail, as the composer does. */}
        <div style={{ flexShrink: 0, minWidth: 0, marginRight: showsMinimapRail ? CHAT_MINIMAP_WIDTH : 0 }}>
          <ExtensionStatusBar
            statuses={extensionStatuses}
            widgets={extensionWidgets}
            footer={extensionFooter}
            onFooterResize={resizeExtensionFooter}
            onCommand={handleSend}
            commandsDisabled={sessionBusy}
          />
        </div>
      </div>
      {/* The minimap's rail runs the chat's full height, beside the composer
          as well as the transcript (#2088): the composer's right padding and
          the transcript's spacer above keep its room. */}
      {showsMinimapRail && (
        <div style={{ position: "absolute", top: 0, right: 0, bottom: 0, display: "flex", width: CHAT_MINIMAP_WIDTH }}>
          {pendingScrollRestore ? null : (
            <ChatMinimap
              messages={displayMessages}
              getStreamingMessage={getStreamingMessage}
              scrollContainer={scrollContainerRef}
              messageRefs={messageRefs}
              onRevealHistory={revealHistoryForMinimap}
              turnsBefore={visibleEarlierTurnCount}
              turnAnchors={turnAnchors}
              messageLabels={displayMessageLabels}
            />
          )}
        </div>
      )}
      {isEmptyNew && <div className="min-h-0 flex-1" />}
      {isMobile && !panel && (
        <MobileMinimap
          open={mobileMinimapOpen}
          onClose={onMobileMinimapClose ?? noop}
          messages={displayMessages}
          getStreamingMessage={getStreamingMessage}
          scrollContainer={scrollContainerRef}
          messageRefs={messageRefs}
          onRevealHistory={revealHistoryForMinimap}
          turnsBefore={visibleEarlierTurnCount}
          turnAnchors={turnAnchors}
          messageLabels={displayMessageLabels}
        />
      )}
      {forkPickerOpen && (
        <DirectoryPicker
          busy={forkPickerBusy}
          error={forkPickerError}
          onCancel={() => {
            setForkPickerOpen(false);
            setForkPickerError(null);
          }}
          onSelect={(path) => void handleForkPick(path)}
        />
      )}
    </div>
    </WebCardContext.Provider>
  );
}

// The reply being streamed: the one part of the chat a chunk re-renders.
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

const StreamingReply = memo(function StreamingReply({ store, onCommit, toolResults, modelNames, cwd, onOpenFile, onOpenSubagent, answersOnly = false }: {
  store: StreamingStore;
  /** Runs after each chunk is in the DOM. */
  onCommit: () => void;
  toolResults: Map<string, ToolResultMessage>;
  modelNames: Record<string, string>;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  onOpenSubagent?: (sessionId: string, label: string) => void;
  /** A folded live run draws only the answer's text and images here; its thoughts and calls stay in the lines and steps tab. */
  answersOnly?: boolean;
}) {
  const message = useStreamingSelector(store, selectStreamingMessage);
  useLayoutEffect(onCommit, [message, onCommit]);
  if (!message) return null;
  let displayed = message;
  if (answersOnly) {
    // A reply that calls a tool is process, even when it carries text before the
    // call: that text (and its token speed) belongs in Steps, not the chat answer.
    if ((message.content ?? []).some((block) => block.type === "toolCall")) return null;
    const content = (message.content ?? []).filter((block) => block.type === "image" || (block.type === "text" && block.text.trim().length > 0));
    if (content.length === 0) return null;
    displayed = { ...message, content };
  }
  return <MessageView key={streamRateKey(message)} message={displayed} toolResults={toolResults} isStreaming modelNames={modelNames} cwd={cwd} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent} />;
});

// A one-line notice is exactly as tall as its entrance animation pins it, and
// its line sits dead centre: the two 1px borders, a 21px line box (14px at
// line-height 1.5) and this padding twice add up to 60px. Letting the card's
// min-height take the leftover instead leaves the top-aligned text 4.5px above
// the centre, since the rest of the leftover stays under it.
const NOTICE_MIN_HEIGHT_PX = 60;
const NOTICE_LINE_BOX_PX = 21;
const NOTICE_TEXT_PADDING_Y_PX = (NOTICE_MIN_HEIGHT_PX - 2 - NOTICE_LINE_BOX_PX) / 2;
// Toast 整体高度上限；文本区高度上限 = 整体上限 - 上下边框（全局 box-sizing: border-box，
// 文本区的 max-height 已包含它自己的上下 padding，不能再减一次）
const NOTICE_MAX_HEIGHT_PX = 500;
const NOTICE_TEXT_MAX_HEIGHT_PX = NOTICE_MAX_HEIGHT_PX - 2;

export function NoticeShelf({ notices, floating = false, onPauseChange, onClose, closeLabel }: {
  notices: NoticeItem[];
  floating?: boolean;
  onPauseChange?: Dispatch<SetStateAction<string | null>>;
  onClose: (id: string) => void;
  closeLabel: string;
}) {
  if (notices.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        // Right-anchored: every toast's right edge aligns here, widths extend leftward
        alignItems: "flex-end",
        marginBottom: floating ? 0 : 10,
        // Never taller than the box it floats in, the transcript's above the
        // composer: a stack that does not fit scrolls there (#1780). The scroll
        // box clips, so its padding keeps the cards' shadows inside it.
        ...(floating ? {
          maxHeight: "100%",
          overflowY: "auto",
          overscrollBehavior: "contain",
          scrollbarWidth: "thin",
          padding: "4px 12px 24px",
          marginTop: -4,
          marginLeft: -12,
          marginRight: -12,
        } as const : {}),
      }}
    >
      {notices.map((notice, index) => {
        const color = notice.type === "error"
          ? "var(--danger)"
          : notice.type === "warning"
            ? "var(--warning)"
            : notice.type === "success"
              ? "var(--success)"
              : "var(--accent)";
        // A notice lets go of its own hold only: the pointer may already rest on another.
        const letGo = () => onPauseChange?.((held) => (held === notice.id ? null : held));
        return (
          <div
            key={notice.id}
            className="notice-shelf-item"
            onMouseEnter={() => onPauseChange?.(notice.id)}
            // A click focuses the text too, but its focus holds no notice: it stays when the
            // pointer leaves, and the notice would never go. The keyboard's does, and so does
            // a tap where nothing hovers: a phone has no other way to keep one for reading.
            onMouseLeave={(event) => {
              if (!event.currentTarget.querySelector(":focus-visible")) letGo();
            }}
            onFocus={(event) => {
              if (event.target.matches(":focus-visible") || !window.matchMedia?.("(hover: hover)").matches) onPauseChange?.(notice.id);
            }}
            onBlur={(event) => {
              if (!event.currentTarget.matches(":hover")) letGo();
            }}
            style={{
              display: "flex",
              // Top-align children so the type dot sits by the first line on multi-line toasts
              alignItems: "flex-start",
              gap: 10,
              minHeight: NOTICE_MIN_HEIGHT_PX,
              height: "auto",
              // 整体高度上限：超出后由文本区内部滚动承担（见下方 span 的 overflowY），
              // 容器自身保持 hidden，小圆点固定在顶部不随文本滚动
              maxHeight: NOTICE_MAX_HEIGHT_PX,
              // The floating wrapper is pointerEvents:"none" (click-through by design),
              // so the toast itself must opt back into interactivity or hover events never reach it
              pointerEvents: "auto",
              marginBottom: index === notices.length - 1 ? 0 : 6,
              // Each card keeps its height; the shelf scrolls instead of squeezing them
              flexShrink: 0,
              overflow: "hidden",
              borderRadius: 14,
              border: "1px solid color-mix(in srgb, var(--border) 70%, transparent)",
              background: "var(--bg)",
              color: "var(--text-muted)",
              width: "fit-content",
              maxWidth: "min(100%, 620px)",
              boxShadow: floating
                ? "0 1px 2px rgba(15,23,42,0.05), 0 10px 28px -14px rgba(15,23,42,0.24)"
                : "0 1px 2px rgba(15,23,42,0.04), 0 8px 24px -12px rgba(15,23,42,0.10)",
              fontSize: 14,
              lineHeight: 1.5,
              transformOrigin: "top right",
              // Use backwards fill for the entrance animation so height styles return to
              // inline styles once it finishes; otherwise the keyframe's fixed 60px would
              // stick around in fill mode and permanently clamp the expanded toast
              animation: notice.exiting
                ? "notice-shelf-out 0.18s ease-in forwards"
                : "notice-shelf-in 0.18s ease-out backwards",
              padding: "0 12px",
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: color,
                flexShrink: 0,
                // Align with the optical center of the first text line: the text's
                // vertical padding + (21px line box - 7px dot) / 2
                marginTop: NOTICE_TEXT_PADDING_Y_PX + 7,
              }}
            />
            {/* Full text by default: pre-line preserves \n (nowrap/normal collapse
                newlines into spaces) and long lines wrap instead of truncating;
                content taller than the cap scrolls inside the text area */}
            <span
              tabIndex={0}
              style={{ padding: `${NOTICE_TEXT_PADDING_Y_PX}px 0`, minWidth: 0, maxWidth: "100%", maxHeight: NOTICE_TEXT_MAX_HEIGHT_PX, overflowY: "auto", scrollbarWidth: "thin", whiteSpace: "pre-line", wordBreak: "break-word" }}
            >
              {splitNoticeText(notice.message).map((part, partIndex) => part.kind === "art" ? (
                // A terminal QR code or bar (#755): every space kept, rows touching, and a
                // font stack whose first font has the blocks too (the bundled Noto subset
                // has none, so spaces and blocks would come from fonts of different widths).
                <span
                  key={partIndex}
                  style={{
                    display: "inline-block",
                    verticalAlign: "top",
                    maxWidth: "100%",
                    overflowX: "auto",
                    whiteSpace: "pre",
                    fontFamily: "Menlo, Consolas, 'DejaVu Sans Mono', monospace",
                    lineHeight: 1,
                    color: "var(--text)",
                  }}
                >
                  {part.text}
                </span>
              ) : <Fragment key={partIndex}>{splitNoticeLinks(part.text).map((piece, pieceIndex) => piece.kind === "link" ? (
                <a
                  key={`${partIndex}-${pieceIndex}`}
                  href={piece.text}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "var(--accent)", textDecoration: "underline", textUnderlineOffset: 2, wordBreak: "break-all" }}
                >
                  {piece.text}
                </a>
              ) : piece.text)}</Fragment>)}
            </span>
            <button
              type="button"
              className="notice-shelf-close"
              aria-label={closeLabel}
              title={closeLabel}
              onClick={() => onClose(notice.id)}
            >
              <CloseIcon size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

type ExtensionDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;

function getExtensionDialogSummary(request: ExtensionDialogRequest): string | undefined {
  if (request.method === "select" && request.options.length > 0) return stripAnsi(request.options[0]);
  if (request.method === "confirm") {
    const firstLine = stripAnsi(request.message).split("\n").find((line) => line.trim());
    return firstLine?.trim();
  }
  return undefined;
}

/** "+N more": requests of the same kind queued behind the one on screen, each shown once that one closes. */
function ExtensionWaitingCount({ count }: { count: number }) {
  const { t } = useI18n();
  if (count <= 0) return null;
  return (
    <span style={{ fontSize: 11, fontWeight: 650, color: "var(--accent)", whiteSpace: "nowrap", flexShrink: 0 }}>
      {t("chat.extensionMoreWaiting", { count })}
    </span>
  );
}

/** Corner brackets pointing outward; when expanded they point inward (restore). */
function ExtensionSizeIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {expanded
        ? <path d="M3.5 1v2.5H1M6.5 1v2.5H9M6.5 9v-2.5H9M3.5 9v-2.5H1" />
        : <path d="M1 3.5V1h2.5M6.5 1H9v2.5M9 6.5V9H6.5M3.5 9H1V6.5" />}
    </svg>
  );
}

function ExtensionDialog({
  request,
  waitingCount,
  onRespond,
}: {
  request: ExtensionDialogRequest;
  /** Further dialogs queued behind this one; each opens after this one is answered. */
  waitingCount: number;
  onRespond: (request: ExtensionDialogRequest, response: { value: string } | { confirmed: boolean } | { cancelled: true }) => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(request.method === "editor" ? request.prefill ?? "" : "");
  const [collapsed, setCollapsed] = useState(false);
  // Dialogs open at the historical width and grow only when their own content cannot
  // fit (a code block or table that would scroll sideways), so no extension has to ask
  // for room. The maximize button is the user's own override for this dialog (#947).
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [fitWidth, setFitWidth] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const toggleFull = useCallback(() => setFull((prev) => !prev), []);
  const [now, setNow] = useState(() => Date.now());
  const focusFirstOption = useCallback((element: HTMLDivElement | null) => element?.focus(), []);
  const summary = getExtensionDialogSummary(request);
  const remainingSeconds = request.expiresAt === undefined
    ? null
    : Math.max(0, Math.ceil((request.expiresAt - now) / 1000));

  useLayoutEffect(() => {
    if (collapsed) return;
    const dialog = dialogRef.current;
    const title = titleRef.current;
    const body = bodyRef.current;
    if (!dialog || !title || !body) return;
    let disposed = false;
    const fit = () => {
      if (disposed) return;
      // The title is Markdown too, and `select` has no message: its table or fence is often there.
      const blocks = [title, body].flatMap((part) => Array.from(part.querySelectorAll<HTMLElement>("pre, .markdown-table-wrap")));
      if (blocks.length === 0) return;
      // Code fences wrap their long lines; measured unwrapped, they still widen
      // the dialog as far as the screen allows and wrap only past that. The
      // class is an attribute change, which the observer below does not watch.
      dialog.classList.add("extension-dialog-measuring");
      const overflows = blocks.map((block) => block.scrollWidth - block.clientWidth);
      dialog.classList.remove("extension-dialog-measuring");
      const needed = fitExtensionDialogWidth(dialog.offsetWidth, overflows);
      // Only ever grow: shrinking again would make the dialog jump while it is read.
      if (needed !== null) setFitWidth((prev) => (prev !== null && prev >= needed ? prev : needed));
    };
    fit();
    // Highlighted code replaces its plain fallback after the first paint, and a web
    // font can change glyph widths once it arrives.
    // Not the whole dialog: its header's countdown changes every second.
    const mutations = new MutationObserver(fit);
    mutations.observe(title, { childList: true, subtree: true, characterData: true });
    mutations.observe(body, { childList: true, subtree: true, characterData: true });
    void document.fonts?.ready.then(fit);
    return () => {
      disposed = true;
      mutations.disconnect();
    };
  }, [collapsed]);

  useEffect(() => {
    if (request.expiresAt === undefined) return;
    // The server closes expired requests via extension_ui_closed.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [request.expiresAt]);

  const countdown = remainingSeconds !== null && (
    <span style={{ fontSize: 11, color: "var(--text-dim)", whiteSpace: "nowrap", flexShrink: 0 }}>
      {t("chat.extensionExpiresIn", { seconds: remainingSeconds })}
    </span>
  );

  const submitValue = () => {
    if (request.method === "confirm") {
      onRespond(request, { confirmed: true });
    } else {
      onRespond(request, { value });
    }
  };

  return (
    <div
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        onRespond(request, { cancelled: true });
      }}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 90,
        display: "flex",
        alignItems: collapsed ? "flex-start" : "center",
        justifyContent: "center",
        padding: 20,
        pointerEvents: "none",
      }}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-expanded={false}
          style={{
            pointerEvents: "auto",
            display: "flex",
            alignItems: "center",
            gap: 10,
            maxWidth: "min(560px, 100%)",
            width: "100%",
            padding: "10px 12px",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: "var(--bg)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.18)",
            color: "var(--text)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 650, color: "var(--accent)", flexShrink: 0 }}>
            {t("chat.extensionPending")}
          </span>
          <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
            {stripAnsi(request.title)}
          </span>
          {summary && (
            <span style={{ fontSize: 12, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "34%", flexShrink: 1 }}>
              {summary}
            </span>
          )}
          <ExtensionWaitingCount count={waitingCount} />
          {countdown}
          <span style={{ fontSize: 12, color: "var(--text-muted)", flexShrink: 0 }}>
            {t("chat.extensionExpand")}
          </span>
        </button>
      ) : (
      <div
        ref={dialogRef}
        role="dialog"
        className="motion-open-dialog"
        aria-label={stripAnsi(request.title)}
        style={{
          pointerEvents: "auto",
          // "Full" fills the content region above the composer: the overlay is inset:0 with
          // 20px padding, so 100% keeps that breathing room without covering the input.
          width: full ? "100%" : `min(${fitWidth ?? EXTENSION_DIALOG_BASE_WIDTH}px, 100%)`,
          maxHeight: full ? "100%" : "min(760px, 100%)",
          display: "flex",
          flexDirection: "column",
          border: "1px solid var(--border)",
          borderRadius: 8,
          background: "var(--bg)",
          boxShadow: "0 20px 60px rgba(0,0,0,0.28)",
          overflow: "hidden",
        }}
      >
        <div style={{ flexShrink: 1, minHeight: 0, display: "flex", alignItems: "flex-start", gap: 8, padding: "12px 14px", borderBottom: "1px solid var(--border)", maxHeight: "50vh", overflowY: "auto" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {/* select/input/editor have no separate message field, so extensions put
                multi-line text, tables and fences here. Markdown like the confirm message
                and the options, with every line break and indent kept as pi's TUI shows them. */}
            <div ref={titleRef} style={{ color: "var(--text)", overflowWrap: "anywhere" }}>
              <MarkdownBody className="extension-dialog-title" keepTextLayout>{stripAnsi(request.title)}</MarkdownBody>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 3, color: "var(--text-dim)", fontSize: 11, fontFamily: "var(--font-mono)" }}>
              <span>{t("chat.extensionRequest")}</span>
              <ExtensionWaitingCount count={waitingCount} />
              {countdown}
            </div>
          </div>
          <button
            type="button"
            onClick={toggleFull}
            title={full ? t("chat.extensionRestoreSize") : t("chat.extensionMaximize")}
            aria-label={full ? t("chat.extensionRestoreSize") : t("chat.extensionMaximize")}
            style={{
              display: "grid",
              placeItems: "center",
              width: 28,
              height: 28,
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-panel)",
              color: "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <ExtensionSizeIcon expanded={full} />
          </button>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-expanded={true}
            title={t("chat.extensionCollapse")}
            aria-label={t("chat.extensionCollapse")}
            style={{
              display: "grid",
              placeItems: "center",
              width: 28,
              height: 28,
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-panel)",
              color: "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="2 3.5 5 6.5 8 3.5" />
            </svg>
          </button>
        </div>

        <div
          ref={bodyRef}
          style={{
            padding: 14,
            flex: "1 1 auto", minHeight: 0, overflowY: "auto",
          }}
        >
          {request.method === "confirm" && (
            <MarkdownBody>{stripAnsi(request.message)}</MarkdownBody>
          )}
          {request.method === "select" && (
            <div
              onKeyDown={(event) => {
                if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(event.key)) return;
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-extension-option]"));
                const index = buttons.indexOf(event.target as HTMLElement);
                if (index < 0) return;
                event.preventDefault();
                const next = event.key === "Home" ? 0
                  : event.key === "End" ? buttons.length - 1
                  : (index + (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
                buttons[next].focus({ preventScroll: true });
                buttons[next].scrollIntoView({ block: "nearest" });
              }}
              style={{ display: "grid", gap: 8 }}
            >
              {request.options.map((option, index) => (
                <div
                  key={option}
                  role="button"
                  tabIndex={0}
                  data-extension-option
                  aria-label={stripAnsi(option)}
                  ref={index === 0 ? focusFirstOption : undefined}
                  onClick={() => onRespond(request, { value: option })}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onRespond(request, { value: option });
                  }}
                  style={{
                    width: "100%",
                    padding: "9px 10px",
                    borderRadius: 7,
                    border: "1px solid var(--border)",
                    background: "var(--bg-panel)",
                    color: "var(--text)",
                    cursor: "pointer",
                    textAlign: "left",
                    fontSize: 13,
                    overflowWrap: "anywhere",
                    // Match the scroller's padding so keyboard navigation never parks the
                    // option flush against the edge, where whole-pixel scroll snapping and
                    // overflow clipping cut off its focus ring.
                    scrollMargin: 14,
                  }}
                >
                  <div inert>
                    <MarkdownBody>{stripAnsi(option)}</MarkdownBody>
                  </div>
                </div>
              ))}
            </div>
          )}
          {request.method === "input" && (
            <input
              autoFocus
              value={value}
              placeholder={request.placeholder}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) submitValue();
              }}
              style={{
                width: "100%",
                padding: "9px 10px",
                borderRadius: 7,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                outline: "none",
                fontSize: 13,
              }}
            />
          )}
          {request.method === "editor" && (
            <textarea
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) submitValue();
              }}
              style={{
                width: "100%",
                minHeight: 220,
                padding: 10,
                borderRadius: 7,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                outline: "none",
                resize: "vertical",
                fontSize: 13,
                lineHeight: 1.55,
                fontFamily: "var(--font-mono)",
              }}
            />
          )}
        </div>

        <div style={{ flexShrink: 0, display: "flex", justifyContent: "flex-end", gap: 8, padding: "10px 14px", borderTop: "1px solid var(--border)", background: "var(--bg-panel)" }}>
          <button
            autoFocus={request.method === "confirm" || (request.method === "select" && request.options.length === 0)}
            onClick={() => onRespond(request, { cancelled: true })}
            style={{
              padding: "6px 10px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text-muted)",
              cursor: "pointer",
            }}
          >
             {t("chat.cancel")}
          </button>
          {request.method === "confirm" ? (
            <button
              onClick={submitValue}
              style={{
                padding: "6px 10px",
                borderRadius: 6,
                border: "1px solid var(--accent)",
                background: "var(--accent)",
                color: "var(--accent-contrast)",
                cursor: "pointer",
              }}
            >
               {t("chat.confirm")}
            </button>
          ) : request.method !== "select" ? (
            <button
              onClick={submitValue}
              style={{
                padding: "6px 10px",
                borderRadius: 6,
                border: "1px solid var(--accent)",
                background: "var(--accent)",
                color: "var(--accent-contrast)",
                cursor: "pointer",
              }}
            >
               {t("chat.submit")}
            </button>
          ) : null}
        </div>
      </div>
      )}
    </div>
  );
}

type ExtensionCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;

const CUSTOM_UI_RESIZE_DELAY_MS = 120;

function ExtensionCustomPanel({
  request,
  waitingCount,
  onInput,
  onResize,
  card,
}: {
  request: ExtensionCustomRequest;
  /** Further custom panels queued behind this one; each opens after this one closes. */
  waitingCount: number;
  onInput: (request: ExtensionCustomRequest, data: string) => void;
  /** The panel holds this many terminal columns: the component renders again to fit them. */
  onResize: (requestId: string, columns: number) => void;
  /** The command's web card draws the request instead of its TUI lines (ADR 0008). */
  card: {
    sessionId: string;
    onAnswer: (requestId: string, value: unknown) => void;
    onMessage: (requestId: string, message: unknown) => void;
    onFallBack: (requestId: string) => void;
  } | null;
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [linesElement, setLinesElement] = useState<HTMLPreElement | null>(null);
  const [frameElement, setFrameElement] = useState<HTMLDivElement | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const displayLines = normalizeCustomPanelLines(request.lines);
  // pi renders a component to its terminal's width; here the panel is the terminal, so a
  // phone gets lines it can show whole instead of 92 columns cut off at the edge.
  const columns = useTerminalColumns(linesElement, frameElement);
  const requestId = request.id;
  useEffect(() => {
    if (columns === null) return;
    // A window dragged narrower reports once it settles, not on every column it passes.
    const timer = setTimeout(() => onResize(requestId, columns), CUSTOM_UI_RESIZE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [requestId, columns, onResize]);
  const summary = displayLines.map(stripAnsi).find((line) => line.trim())?.trim();
  // A phone's soft keyboard has no arrows or Esc, which most panels navigate with.
  // The panel is keyed by its request, so a pending CTRL or ALT ends with it.
  const showExtraKeys = useTerminalExtraKeysVisible();
  const { modifiers, consumeModifiers, toggleModifier } = useTerminalModifiers();
  const sendTyped = (data: string) => onInput(request, applyTerminalModifiers(data, consumeModifiers()));
  // pi's TUI never turns on application cursor mode, so the terminal it runs in sends
  // CSI arrows (`ESC [ A`), as a hardware arrow key does here (toTerminalKeyData).
  const sendExtraKey = (key: TerminalExtraKey) => onInput(request, terminalExtraKeySequence(key, consumeModifiers(), false));

  // On a phone the extra keys navigate; focusing the input would open the soft keyboard
  // over the panel. A tap on the panel still focuses it for typing.
  useEffect(() => {
    if (!collapsed && !card && !showExtraKeys) inputRef.current?.focus();
  }, [card, collapsed, showExtraKeys]);

  return (
    <div
      ref={setFrameElement}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 95,
        display: "flex",
        alignItems: collapsed ? "flex-start" : "center",
        justifyContent: "center",
        padding: 20,
        pointerEvents: "none",
      }}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-expanded={false}
          style={{
            pointerEvents: "auto",
            display: "flex",
            alignItems: "center",
            gap: 10,
            maxWidth: "min(920px, 100%)",
            width: "100%",
            padding: "10px 12px",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: "var(--bg)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.18)",
            color: "var(--text)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 650, color: "var(--accent)", flexShrink: 0 }}>
            {t("chat.extensionPending")}
          </span>
          <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
            {t("chat.extensionPanel")}
          </span>
          {summary && (
            <span style={{ fontSize: 12, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "34%", flexShrink: 1 }}>
              {summary}
            </span>
          )}
          <ExtensionWaitingCount count={waitingCount} />
          <span style={{ fontSize: 12, color: "var(--text-muted)", flexShrink: 0 }}>
            {t("chat.extensionExpand")}
          </span>
        </button>
      ) : (
      <div
        role="dialog"
        className="extension-custom-panel motion-open-dialog"
        onClick={(event) => {
          if (!card && !(event.target as HTMLElement).closest("button")) inputRef.current?.focus();
        }}
        style={{
          pointerEvents: "auto",
          position: "relative",
          // The extension already wrapped its lines to the width it asked for; show them
          // whole when that is wider than the usual 920px instead of scrolling sideways.
          // A card lays itself out in the usual width.
          width: card ? "min(920px, 100%)" : "max-content",
          minWidth: "min(920px, 100%)",
          maxWidth: "100%",
          maxHeight: "min(760px, 100%)",
          display: "flex",
          flexDirection: "column",
          border: "1px solid var(--border)",
          borderRadius: 8,
          background: "var(--bg)",
          boxShadow: "0 20px 60px rgba(0,0,0,0.28)",
          overflow: "hidden",
          outline: "none",
        }}
      >
        {!card && <CustomUiKeyInput ref={inputRef} onData={sendTyped} />}
        <div style={{ flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 12px", borderBottom: "1px solid var(--border)" }}>
           <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 650 }}>{t("chat.extensionPanel")}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ExtensionWaitingCount count={waitingCount} />
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-expanded={true}
              title={t("chat.extensionCollapse")}
              aria-label={t("chat.extensionCollapse")}
              style={{
                display: "grid",
                placeItems: "center",
                width: 28,
                height: 28,
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text-muted)",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="2 3.5 5 6.5 8 3.5" />
              </svg>
            </button>
            <button
              // A card closes as its own cancel() would. A TUI component gets Esc: pi's cancel key,
              // the one extensions listen for (pi-system-prompt closes on Esc or q, not Ctrl+C).
              // One that ignores it stays open, so its keys go back to it.
              onClick={() => {
                if (card) {
                  card.onAnswer(request.id, undefined);
                  return;
                }
                onInput(request, "\x1b");
                inputRef.current?.focus();
              }}
              style={{
                padding: "5px 9px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text-muted)",
                cursor: "pointer",
                fontSize: 12,
              }}
            >
               {t("chat.close")}
            </button>
          </div>
        </div>
        {card ? (
          <div style={{ minHeight: 0, overflow: "auto" }}>
            <PluginUiCard
              sessionId={card.sessionId}
              request={request}
              title={summary || t("chat.extensionPanel")}
              onAnswer={card.onAnswer}
              onMessage={card.onMessage}
              onFallBack={card.onFallBack}
            />
          </div>
        ) : (
          <pre
            ref={setLinesElement}
            style={{
              margin: 0,
              padding: 14,
              minHeight: 0,
              overflow: "auto",
              background: "var(--bg-panel)",
              color: "var(--text)",
              fontFamily: "var(--font-mono)",
              fontSize: 13,
              lineHeight: 1.45,
              whiteSpace: "pre",
            }}
          >
            <AnsiText text={displayLines.join("\n")} cells />
          </pre>
        )}
        {!card && showExtraKeys && <TerminalExtraKeys modifiers={modifiers} onKey={sendExtraKey} onToggleModifier={toggleModifier} enterKey />}
      </div>
      )}
    </div>
  );
}
