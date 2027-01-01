"use client";

import type { MessageKey } from "@/lib/i18n/types";
import React, {
  memo,
  useRef,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  forwardRef,
  KeyboardEvent,
} from "react";
import type { BuiltinSlashCommandResult, CompactResultInfo, QueuedMessages, SlashCommandInfo } from "@/hooks/useAgentSession";
import type { SkillsResponse } from "@/lib/api-types";
import type { SessionInfo, UserMessage } from "@/lib/types";
import {
  clearDraft,
  getDraft,
  holdStoredDraft,
  mergeRestoredSubmissionDraft,
  mergeRestoredSubmissionText,
  rekeyDraft as rekeyStoredDraft,
  setDraft,
  type ChatDraftImage,
} from "@/lib/draft-store";
import { MAX_ATTACHED_IMAGE_BYTES, MAX_ATTACHED_IMAGES } from "@/lib/image-attachments";
import {
  AT_RESULT_LIMIT,
  buildEntriesFromFiles,
  buildAtInsertText,
  nextAtQuery,
  filterFileEntries,
  narrowPathListing,
  type AtQueryMatch,
  type FileIndexEntry,
  type PathListingResponse,
} from "@/lib/file-fuzzy";
import { isOutsideCwdPathQuery, lastPathSeparator } from "@/lib/at-path";
import { useDebouncedQuery } from "@/hooks/useDebouncedQuery";
import { extractHashQuery, filterSessionEntries, HASH_RESULT_LIMIT, type HashQueryMatch } from "@/lib/session-fuzzy";
import { readListedSessions } from "@/lib/listed-sessions";
import { canAddSessionReference, referenceTitle, withSessionReferences, type SessionReferenceTarget } from "@/lib/session-reference-target";
import { formatShortRelativeTime } from "@/lib/i18n/format";
import { getMarkdownListContinuation, getMarkdownListIndentEdit } from "@/lib/markdown-list-continuation";
import { quoteSeparator } from "@/lib/quoted-selection";
import { formatCompactCount } from "@/lib/session-stats-format";
import { FolderIcon, getFileIcon } from "./FileIcons";
import { SidePanelIcon } from "./SidebarIcons";
import { ImagePreview } from "./ImagePreview";
import { DismissButton } from "./DismissButton";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useEnterSendMode } from "@/hooks/useEnterSendMode";
import { useI18n } from "@/hooks/useI18n";
import { useChatAppearance } from "@/hooks/useChatAppearance";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import type { ToolPreset } from "@/lib/tool-presets";
import { SelectorRow } from "./SelectorRow";
import { ModelSelector, type ModelSelectorOption } from "./ModelSelector";
import { showCompletionMenu, subscribeUpwardMenuMaxHeight } from "@/lib/composer-menus";
import { composerKeyAction } from "@/lib/composer-keys";
import { isInterruptKey } from "@/lib/interrupt-key";
import { pasteIntoComposer } from "@/lib/composer-paste";
import { builtinCommandFocusEffect, queueDraft, runLockedBuiltinCommand, sendDraft } from "@/lib/composer-send";
import { useTokenMenu } from "@/hooks/useTokenMenu";
import {
  argumentCompletionSnapshotKey,
  argumentCompletionSnapshotIsCurrent,
  argumentCompletionIsSuppressed,
  ownsArgumentCompletionRequest,
  argumentCompletionOwnsEscape,
  getArgumentCompletionTarget,
  replaceArgumentCompletion,
} from "@/lib/composer-argument-completion";
import { replaceTextareaRange, autoGrowTextarea, scrollTextareaCaretIntoView, COMPOSER_MAX_HEIGHT } from "@/lib/composer-textarea";
import {
  SlashCommandPaletteItem,
  BUILTIN_SLASH_COMMANDS,
  SLASH_SOURCE_GROUP_LABEL_KEYS,
  getSlashDescription,
  filterSlashCommands,
  editableTemplatePath,
  isDormantSkillCommand,
  buildSlashCommandLayout,
} from "@/lib/composer-slash-commands";
import {
  attachPickedFiles,
  readImageFiles,
  imageToDraftImage,
  draftImagesToAttachedImages,
  canRestoreUserMessage,
  getUserMessageText,
  getUserMessageDraftImages,
  revokeImagePreview,
} from "@/lib/composer-images";
import type { AttachedImage } from "@/lib/composer-images";
export type { AttachedImage };
export { filterModelOptions } from "./ModelSelector";

interface Props {
  onSend: (message: string, images?: AttachedImage[]) => void;
  onAbort: () => void;
  /** PageUp and PageDown scroll the transcript above; absent where none shows. */
  onScrollTranscript?: (direction: "up" | "down") => void;
  onSteer?: (message: string, images?: AttachedImage[]) => void;
  /** Sends the draft to a new side chat instead of the running agent. */
  onSideChat?: (message: string) => void;
  onFollowUp?: (message: string, images?: AttachedImage[]) => void;
  onPromptWithStreamingBehavior?: (message: string, behavior: "steer" | "followUp", images?: AttachedImage[]) => void;
  isStreaming: boolean;
  /** Text-only composer without the session controls or outer spacing. */
  compact?: boolean;
  model?: { provider: string; modelId: string } | null;
  isAutoModelSelection?: boolean;
  modelNames?: Record<string, string>;
  modelList?: { id: string; name: string; label?: string; provider: string; providerName?: string; input?: string[] }[];
  modelError?: string | null;
  /** The session's folder, when it no longer exists (moved or renamed): said instead of a model error (#1422). */
  missingCwd?: string | null;
  showReconnectNotice?: boolean;
  /** Link the old path to where the project went: offered with the Fork below, not for a removed worktree. */
  onLinkMissingCwd?: () => void;
  /** Fork the session into another folder: offered while `missingCwd` is shown and the session can be forked. */
  onForkMissingCwd?: () => void;
  /** Diagnostics from resolving `enabledModels`, e.g. a pattern that matched nothing. */
  modelScopeWarnings?: string[];
  /** Every available model, once loaded for the selector's "all" scope. */
  allModelList?: { id: string; name: string; label?: string; provider: string; providerName?: string }[] | null;
  /** Set only while `enabledModels` narrows the list: loads `allModelList`. */
  onLoadAllModels?: () => void;
  onModelChange?: (provider: string, modelId: string) => void;
  modelSwitching?: boolean;
  /** The model new sessions start with, starred in the model selector. */
  defaultModel?: { provider: string; modelId: string } | null;
  /** Saves a model as the default for new sessions and selects it here. */
  onSetDefaultModel?: (provider: string, modelId: string) => void;
  onCompact?: () => void;
  onAbortCompaction?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
  onDismissCompactError?: () => void;
  compactResult?: CompactResultInfo | null;
  toolPreset?: ToolPreset;
  onToolPresetChange?: (preset: ToolPreset) => void;
  thinkingLevel?: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  /** New session has not committed a thinking level; the button still shows the resolved default. */
  isAutoThinkingSelection?: boolean;
  onThinkingLevelChange?: (level: "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max") => void;
  availableThinkingLevels?: string[] | null;
  thinkingLevelMap?: Record<string, string | null> | null;
  /** `defaultThinkingLevel` saved in settings, starred in the reasoning menu. */
  savedDefaultThinkingLevel?: string | null;
  /** Saves a reasoning level as the default for new sessions and selects it here. */
  onSetDefaultThinkingLevel?: (level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max") => void;
  retryInfo?: { attempt: number; maxAttempts: number; errorMessage?: string } | null;
  queuedMessages?: QueuedMessages | null;
  inputHistory?: string[];
  onRecallQueue?: () => void;
  slashCommands?: SlashCommandInfo[];
  slashCommandsLoading?: boolean;
  /**
   * An extension's dialog or panel is open over the chat. Its layer sits under the composer's
   * menus, so the history, `/` and `@` menus hide meanwhile and come back once it closes: typing
   * `/` in a fresh composer is what shows a dialog session_start asks (#1678).
   */
  extensionUiOpen?: boolean;
  /**
   * An extension's dialog, panel or claimed web card waits on the person. Esc does not stop the
   * run meanwhile: as in pi's TUI, where the extension's UI holds the keys, Esc is that UI's. A
   * waiting card sits in the transcript, so unlike `extensionUiOpen` it leaves the menus alone.
   */
  extensionUiWaiting?: boolean;
  /**
   * An extension asked something the person has not answered: a dialog, or what a run waits for.
   * No message is steered or queued beside it. A panel a command opened (`/context`) asks nothing.
   */
  awaitsAnswer?: boolean;
  /** The next message an extension suggests, grey in the empty composer while no run streams. */
  suggestion?: string | null;
  onDismissSuggestion?: (suggestion: string) => void;
  /** Opens a prompt template from the `/` menu in the file viewer. */
  onOpenFile?: (filePath: string) => void;
  onLoadSlashCommands?: () => Promise<SlashCommandInfo[]> | SlashCommandInfo[];
  onGetArgumentCompletions?: (name: string, prefix: string, signal: AbortSignal) => Promise<Array<{ value: string; label: string; description?: string }> | null>;
  onBuiltinCommand?: (message: string) => Promise<BuiltinSlashCommandResult>;
  soundEnabled?: boolean;
  onSoundToggle?: () => void;
  onAudioUnlock?: () => void;
  draftKey?: string;
  /** Session working directory — enables the @ file autocomplete menu */
  cwd?: string | null;
  /** Files picked with the attach button, handled like files dropped onto the chat. Without it the button takes images only. */
  onAttachFiles?: (files: File[]) => void;
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  /** Add a quoted session's chip: the sidebar's "Insert into chat", a dragged row, or the picker. */
  addSessionReference: (reference: SessionReferenceTarget) => void;
  /** An extension's `setEditorText()`: the draft becomes `text`, as pi's editor `setText()` does (undoable). */
  setText: (text: string) => void;
  /** An extension's `pasteToEditor()`: `text` at the caret as typed, like a paste. */
  pasteText: (text: string) => void;
  /** Insert at the caret as a paragraph of its own: a blockquote must start a line. */
  insertQuote: (text: string) => void;
  insertIfEmpty: (text: string) => void;
  replaceMessage: (message: UserMessage) => void;
  prependText: (text: string) => void;
  addImages: (files: File[]) => void;
  rekeyDraft: (previousKey: string, nextKey: string) => void;
  restoreSubmission: (text: string, images?: ChatDraftImage[], targetDraftKey?: string) => void;
  focus: () => void;
}

// "configured" sends no override, so the session follows settings.json defaultTools.
const TOOL_PRESETS = ["configured", "chat-only", "read-only", "default", "full"] as const;
type ToolPresetLabel = typeof TOOL_PRESETS[number];
const TOOL_PRESET_MAP: Record<ToolPresetLabel, ToolPreset> = {
  configured: "configured",
  "chat-only": "none",
  "read-only": "read-only",
  default: "default",
  full: "full",
};
const THINKING_LEVELS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const THINKING_LEVEL_DESC_KEYS: Record<typeof THINKING_LEVELS[number], MessageKey> = {
  auto: "chat.thinkingUseDefault", off: "chat.thinkingOff", minimal: "chat.thinkingMinimal", low: "chat.thinkingLow",
  medium: "chat.thinkingMedium", high: "chat.thinkingHigh", xhigh: "chat.thinkingXhigh", max: "chat.thinkingMax",
};

export const RUN_END_CLICK_GUARD_MS = 600;

/**
 * When a run ends, Compact (and the tools button) take the place Stop held in
 * the controls row, so the second click of a double click on Stop, or a click
 * aimed at Stop just as the run ends, lands on them. Such a pointer click is
 * ignored; a keyboard one (Enter/Space, `detail` 0) never is.
 */
export function isRunEndStrayClick(detail: number, msSinceRunEnd: number): boolean {
  return detail > 0 && msSinceRunEnd < RUN_END_CLICK_GUARD_MS;
}

/**
 * Whether the composer box stacks its draft above its buttons instead of sitting
 * them side by side. A phone has no room for the steer and follow-up buttons next
 * to the draft: in one row the two of them take more than half the width and the
 * placeholder is cut to "立即引导 / 排队后...". So while a run streams they move to
 * their own right-aligned row below the draft. Quote mode (`compact`) stacks for
 * its own reason: it is a short excerpt, not a full composer.
 */
export function stacksComposerLayout(compact: boolean, isMobile: boolean, isStreaming: boolean): boolean {
  return compact || (isMobile && isStreaming);
}

function QueuedMessageRow({ kind, text }: { kind: "steer" | "follow-up"; text: string }) {
  return (
    <div
      title={text}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "3px 10px",
        fontSize: 12,
        color: "var(--text-muted)",
        minWidth: 0,
      }}
    >
      <span
        style={{
          flexShrink: 0,
          fontSize: 10,
          fontFamily: "var(--font-mono)",
          padding: "1px 7px",
          borderRadius: 999,
          border: `1px solid ${kind === "steer" ? "color-mix(in srgb, var(--accent) 45%, transparent)" : "var(--border)"}`,
          color: kind === "steer" ? "var(--accent)" : "var(--text-dim)",
        }}
      >
        {kind}
      </span>
      <span dir="auto" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{text}</span>
    </div>
  );
}

function ModelNoticeBanner({ tone, title, body, onClose, children }: { tone: "error" | "warning"; title: string; body: string; onClose?: () => void; children?: React.ReactNode }) {
  const { t } = useI18n();
  const color = tone === "error" ? "239,68,68" : "234,179,8";
  const textColor = tone === "error" ? "var(--danger)" : "var(--warning)";
  return (
    <div
      role="alert"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        // Buttons come last: on a phone the text alone takes the lower cap.
        maxHeight: children ? 200 : 120,
        marginBottom: 8,
        padding: "7px 10px",
        overflowY: "auto",
        border: `1px solid rgba(${color},0.3)`,
        borderRadius: 6,
        background: `rgba(${color},0.07)`,
        color: textColor,
        fontSize: 11,
        lineHeight: 1.45,
      }}
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ flexShrink: 0, marginTop: 1 }}
        aria-hidden="true"
      >
        <path d="M10.3 2.9 1.8 17a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 2.9a2 2 0 0 0-3.4 0Z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{body}</div>
        {children}
      </div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label={t("sidebar.dismiss")}
          style={{
            flexShrink: 0,
            background: "none",
            border: "none",
            padding: "0 2px",
            cursor: "pointer",
            color: "inherit",
            opacity: 0.7,
            fontSize: 13,
            lineHeight: 1,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

/**
 * The session's folder no longer exists: nothing was sent, and no model was asked (#1422).
 * `onLink` offers a link at the old path to where the project went (#2569), and `onFork` pi's
 * Fork (pi 1.5.2): the session copied into a folder that exists.
 */
export function MissingCwdBanner({ cwd, onLink, onFork }: { cwd?: string | null; onLink?: () => void; onFork?: () => void }) {
  const { t } = useI18n();
  if (!cwd) return null;
  const actions = [
    { label: t("chat.cwdMissingLink"), onClick: onLink },
    { label: t("sidebar.copyToProject"), onClick: onFork },
  ].filter((action) => action.onClick);
  return (
    <ModelNoticeBanner
      tone="error"
      title={t("chat.cwdMissingTitle")}
      body={t(onLink ? "chat.cwdMissingLinkBody" : "chat.cwdMissingBody", { cwd })}
    >
      {actions.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
          {actions.map(({ label, onClick }) => (
            <button
              key={label}
              type="button"
              onClick={onClick}
              style={{
                padding: "2px 8px",
                border: "1px solid currentColor",
                borderRadius: 5,
                background: "transparent",
                color: "inherit",
                cursor: "pointer",
                font: "inherit",
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </ModelNoticeBanner>
  );
}

export function ModelErrorBanner({ error }: { error?: string | null }) {
  const { t } = useI18n();
  if (!error) return null;
  return <ModelNoticeBanner tone="error" title={t("chat.modelError")} body={error} />;
}

/** True when the selected model is known to accept image input (#584). Unknown modality info never blocks the user. */
export function modelSupportsImageInput(
  model: { provider: string; modelId: string } | null | undefined,
  modelList: { id: string; name: string; provider: string; providerName?: string; input?: string[] }[] | undefined
): boolean {
  if (!model) return true;
  const entry = modelList?.find((m) => m.provider === model.provider && m.id === model.modelId);
  if (!entry || !entry.input) return true;
  return entry.input.includes("image");
}

/** Surfaces `enabledModels` patterns that matched nothing, so a typo is visible (#307). */
export function ModelScopeWarningBanner({ warnings }: { warnings?: string[] }) {
  const { t } = useI18n();
  if (!warnings || warnings.length === 0) return null;
  return (
    <ModelNoticeBanner
      tone="warning"
      title={warnings.length > 1 ? t("chat.modelScopeWarnings") : t("chat.modelScopeWarning")}
      body={warnings.join("\n")}
    />
  );
}

// Keep the slash and argument-completion palettes visually consistent.
function paletteShellStyle(maxHeight: string): React.CSSProperties {
  return {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: "calc(100% + 8px)",
    zIndex: 120,
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
    overflow: "hidden",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    maxHeight,
  };
}

function paletteHeaderStyle(): React.CSSProperties {
  return {
    padding: "8px 10px",
    borderBottom: "1px solid var(--border)",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    fontSize: 11,
    color: "var(--text-dim)",
    flexShrink: 0,
  };
}

function paletteCardStyle(active: boolean): React.CSSProperties {
  return {
    width: "100%",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 4,
    justifyContent: "center",
    padding: "8px 10px",
    border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
    borderRadius: 7,
    background: active ? "var(--bg-selected)" : "var(--bg-panel)",
    color: "var(--text)",
    cursor: "pointer",
    textAlign: "left",
    boxShadow: active ? "0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent)" : "none",
  };
}

// Memoized: its props hold still while a reply streams or a tool runs, and the
// chat around it re-renders through both.
export const ChatInput = memo(forwardRef<ChatInputHandle, Props>(function ChatInput({
  onSend, onAbort, onScrollTranscript, onSteer, onSideChat, onFollowUp, isStreaming, model, isAutoModelSelection, modelNames, modelList, modelError, missingCwd, onLinkMissingCwd, onForkMissingCwd, showReconnectNotice, modelScopeWarnings, allModelList, onLoadAllModels, onModelChange, modelSwitching,
  defaultModel, onSetDefaultModel,
  onCompact, onAbortCompaction, isCompacting, compactError, onDismissCompactError, compactResult, toolPreset, onToolPresetChange,
  thinkingLevel, isAutoThinkingSelection = false, onThinkingLevelChange, availableThinkingLevels, thinkingLevelMap,
  savedDefaultThinkingLevel, onSetDefaultThinkingLevel,
  retryInfo, queuedMessages, inputHistory = [], onRecallQueue,
  slashCommands, slashCommandsLoading, onOpenFile, onLoadSlashCommands, onGetArgumentCompletions,
  extensionUiOpen = false, extensionUiWaiting = false, awaitsAnswer = false,
  suggestion, onDismissSuggestion,
  onBuiltinCommand,
  soundEnabled, onSoundToggle, onAudioUnlock,
  onPromptWithStreamingBehavior,
  draftKey,
  cwd,
  onAttachFiles,
  compact = false,
}: Props, ref) {
  const { t, locale } = useI18n();
  const { fontSize } = useChatAppearance();
  const { ui: uiFontFamily, uiWeight } = useFontPreferences();
  const isMobile = useIsMobile();
  // The controls row under the composer: a finger's 44px on a phone.
  const controlSize = isMobile ? 44 : 32;
  const enterSendMode = useEnterSendMode();
  const [value, setValue] = useState(() => (draftKey ? getDraft(draftKey)?.value ?? "" : ""));
  const [toolDropdownOpen, setToolDropdownOpen] = useState(false);
  const [thinkingDropdownOpen, setThinkingDropdownOpen] = useState(false);
  const [controlsMenuOpen, setControlsMenuOpen] = useState(false);
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>(() => (
    draftKey ? draftImagesToAttachedImages(getDraft(draftKey)?.images) : []
  ));
  // Quoted sessions show as chips beside the images; their `[title](#session:id)`
  // tokens are written into the message only when it is sent (#1716).
  const [attachedReferences, setAttachedReferences] = useState<SessionReferenceTarget[]>(() => (
    draftKey ? getDraft(draftKey)?.references ?? [] : []
  ));
  const trimmedValue = value.trimStart();
  const bashMode = attachedImages.length === 0 && attachedReferences.length === 0 && trimmedValue.startsWith("!");
  const bashExcluded = bashMode && trimmedValue.startsWith("!!");
  const [argumentCompletions, setArgumentCompletions] = useState<Array<{ value: string; label: string; description?: string }>>([]);
  const argumentCompletionsRef = useRef(argumentCompletions);
  argumentCompletionsRef.current = argumentCompletions;
  const [argumentCompletionIndex, setArgumentCompletionIndex] = useState(0);
  const [argumentCompletionMaxHeight, setArgumentCompletionMaxHeight] = useState<number | null>(null);
  const [argumentCaretRevision, setArgumentCaretRevision] = useState(0);
  const [slashMenuMaxHeight, setSlashMenuMaxHeight] = useState<number | null>(null);
  const [atQuery, setAtQuery] = useState<AtQueryMatch | null>(null);
  /** The file the @ menu just inserted, until the next edit: a backspace into it reopens the menu, as in the TUI. */
  const pickedFileRef = useRef<AtQueryMatch["folder"]>(undefined);
  const [atMenuMaxHeight, setAtMenuMaxHeight] = useState<number | null>(null);
  // # session autocomplete: like @ for files, but the completion inserts a
  // reference token whose transcript the server quotes at send time
  // (lib/session-reference.ts).
  const [hashQuery, setHashQuery] = useState<HashQueryMatch | null>(null);
  const [hashMenuMaxHeight, setHashMenuMaxHeight] = useState<number | null>(null);
  const [hashSessions, setHashSessions] = useState<SessionInfo[] | null>(null);
  const [hashLoading, setHashLoading] = useState(false);
  const [imageWarningDismissed, setImageWarningDismissed] = useState(false);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);
  const [historyActiveIndex, setHistoryActiveIndex] = useState(0);
  const [builtinCommandPending, setBuiltinCommandPending] = useState(false);
  const builtinCommandPendingRef = useRef(false);
  const builtinCommandFocusRef = useRef<HTMLTextAreaElement | null>(null);
  const [fileIndex, setFileIndex] = useState<{ cwd: string; entries: FileIndexEntry[]; truncated: boolean } | null>(null);
  const [fileIndexLoading, setFileIndexLoading] = useState(false);
  const [skillDormancyState, setSkillDormancyState] = useState<{
    cwd: string;
    values: Record<string, boolean>;
  } | null>(null);
  const skillDormancy = cwd && skillDormancyState?.cwd === cwd
    ? skillDormancyState.values
    : {};

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const toolDropdownRef = useRef<HTMLDivElement>(null);
  const thinkingDropdownRef = useRef<HTMLDivElement>(null);
  const controlsMenuRef = useRef<HTMLDivElement>(null);
  const historyMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const pendingPasteRef = useRef<object | null>(null);
  const slashCommandsRequestedRef = useRef(false);
  const argumentCompletionRequestRef = useRef(0);
  const argumentCompletionAbortRef = useRef<AbortController | null>(null);
  const argumentCompletionSnapshotRef = useRef<string | null>(null);
  const argumentCompletionRequestSnapshotRef = useRef<string | null>(null);
  const argumentCompletionSuppressedRef = useRef<string | null>(null);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const slashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const argumentCompletionItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const argumentCompletionMenuRef = useRef<HTMLDivElement>(null);
  const atMenuRef = useRef<HTMLDivElement>(null);
  const atItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hashMenuRef = useRef<HTMLDivElement>(null);
  const hashItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hashFetchingRef = useRef(false);
  const historyItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const fileIndexMetaRef = useRef<{ cwd: string; fetchedAt: number } | null>(null);
  const fileIndexFetchingRef = useRef<string | null>(null);
  const draftKeyRef = useRef(draftKey);
  const valueRef = useRef(value);
  const attachedImagesRef = useRef(attachedImages);
  const attachedReferencesRef = useRef(attachedReferences);
  // The image reads under way, one object per draft: a read that ends after the
  // draft was sent, cleared or switched finds another one here and is dropped.
  const imageReadsRef = useRef({ pending: 0 });
  const [readingImages, setReadingImages] = useState(false);
  const [failedImages, setFailedImages] = useState<string[]>([]);
  valueRef.current = value;
  attachedImagesRef.current = attachedImages;
  attachedReferencesRef.current = attachedReferences;
  const argumentCompletionVisible = !extensionUiOpen && !isComposingRef.current && argumentCompletions.length > 0
    && argumentCompletionSnapshotIsCurrent(argumentCompletionSnapshotRef.current, argumentCompletionSnapshotKey(
      textareaRef.current?.value ?? value,
      textareaRef.current?.selectionStart ?? 0,
      textareaRef.current?.selectionEnd ?? 0,
      draftKey,
    ));

  // A referenced session joins the composer as a chip: its text never enters the
  // textarea, so the draft stays the user's own words and the token is built
  // when the message is sent (lib/session-reference-target.ts).
  const addSessionReference = useCallback((reference: SessionReferenceTarget) => {
    const current = attachedReferencesRef.current;
    const next = canAddSessionReference(current, reference.id) ? [...current, reference] : current;
    if (next !== current) {
      attachedReferencesRef.current = next;
      setAttachedReferences(next);
    }
    setHashQuery(null);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      autoGrowTextarea(ta);
    });
  }, []);

  useImperativeHandle(ref, () => ({
    addSessionReference,
    setText(text: string) {
      const ta = textareaRef.current;
      if (!ta) {
        valueRef.current = text;
        setValue(text);
        return;
      }
      // Selected whole, the draft goes in one undoable insert; a collapsed caret
      // would delete it character by character.
      ta.setSelectionRange(0, ta.value.length);
      replaceTextareaRange(ta, 0, ta.value.length, text);
      setAtQuery(null);
      setHashQuery(null);
      requestAnimationFrame(() => autoGrowTextarea(ta));
    },
    pasteText(text: string) {
      // An empty paste inserts nothing, as in the TUI; over a selection it would delete it.
      if (!text) return;
      const ta = textareaRef.current;
      if (!ta) {
        setValue((v) => v + text);
        return;
      }
      replaceTextareaRange(ta, ta.selectionStart ?? ta.value.length, ta.selectionEnd ?? ta.value.length, text);
      setAtQuery(null);
      setHashQuery(null);
      requestAnimationFrame(() => autoGrowTextarea(ta));
    },
    insertIfEmpty(text: string) {
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      if (current.trim()) return;
      valueRef.current = text;
      setValue(text);
      setAtQuery(null);
      setHashQuery(null);
      requestAnimationFrame(() => {
        if (!ta) return;
        ta.focus();
        autoGrowTextarea(ta);
        scrollTextareaCaretIntoView(ta);
      });
    },
    replaceMessage(message: UserMessage) {
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      if (!canRestoreUserMessage(current, attachedImagesRef.current.length, imageReadsRef.current.pending)) return;

      const restoredText = getUserMessageText(message);
      const restoredImages = draftImagesToAttachedImages(getUserMessageDraftImages(message));
      valueRef.current = restoredText;
      attachedImagesRef.current = restoredImages;
      setValue(restoredText);
      setAtQuery(null);
      setHashQuery(null);
      setHistoryMenuOpen(false);
      setAttachedImages((prev) => {
        prev.forEach(revokeImagePreview);
        return restoredImages;
      });
      requestAnimationFrame(() => {
        if (!ta) return;
        ta.focus();
        autoGrowTextarea(ta);
        scrollTextareaCaretIntoView(ta);
      });
    },
    prependText(text: string) {
      if (!text.trim()) return;
      const ta = textareaRef.current;
      const current = ta ? ta.value : value;
      // Mirrors the TUI's queue restore: queued text first, then whatever
      // the user already typed, separated by a blank line.
      const combined = [text, current].filter((t) => t.trim()).join("\n\n");
      valueRef.current = combined;
      setValue(combined);
      setAtQuery(null);
      setHashQuery(null);
      requestAnimationFrame(() => {
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(combined.length, combined.length);
        autoGrowTextarea(ta);
        scrollTextareaCaretIntoView(ta);
      });
    },
    rekeyDraft(previousKey: string, nextKey: string) {
      if (previousKey === nextKey) return;
      if (draftKeyRef.current !== previousKey) {
        rekeyStoredDraft(previousKey, nextKey);
        return;
      }

      const currentDraft = {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        references: attachedReferencesRef.current,
      };
      const moved = rekeyStoredDraft(previousKey, nextKey, currentDraft) ?? { value: "", images: [] };
      const unchanged = moved.value === currentDraft.value
        && moved.images.length === currentDraft.images.length
        && moved.images.every((image, index) => (
          image.data === currentDraft.images[index]?.data
          && image.mimeType === currentDraft.images[index]?.mimeType
        ));
      draftKeyRef.current = nextKey;
      if (unchanged) return;

      const movedImages = draftImagesToAttachedImages(moved.images);
      valueRef.current = moved.value;
      attachedImagesRef.current = movedImages;
      setValue(moved.value);
      setAttachedImages((current) => {
        current.forEach(revokeImagePreview);
        return movedImages;
      });
      setAtQuery(null);
      setHashQuery(null);
      setHistoryMenuOpen(false);
    },
    restoreSubmission(text: string, images?: ChatDraftImage[], targetDraftKey?: string) {
      if (!text.trim() && !images?.length) return;

      // clearInput is queued before the submission handler runs. Compose with
      // that queued state so a fast rejection cannot observe stale DOM text and
      // then get overwritten by the clear.
      const currentDraftKey = draftKeyRef.current;
      const destinationDraftKey = targetDraftKey ?? currentDraftKey;
      const targetsCurrentComposer = destinationDraftKey === currentDraftKey;
      const storedDraft = !targetsCurrentComposer && destinationDraftKey
        ? getDraft(destinationDraftKey)
        : null;
      const restoredDraft = mergeRestoredSubmissionDraft(
        text,
        images,
        targetsCurrentComposer ? valueRef.current : (storedDraft?.value ?? ""),
        targetsCurrentComposer
          ? attachedImagesRef.current.map(imageToDraftImage)
          : (storedDraft?.images ?? []),
      );
      // The first optimistic message switches ChatWindow out of its empty-state
      // layout and remounts this component. Persist synchronously so recovery is
      // not lost if this instance is the one being unmounted.
      if (destinationDraftKey) setDraft(destinationDraftKey, restoredDraft);
      if (!targetsCurrentComposer) return;
      const restoredImages = images?.length
        ? [
            ...draftImagesToAttachedImages(images).slice(
              0,
              Math.max(0, MAX_ATTACHED_IMAGES - attachedImagesRef.current.length),
            ),
            ...attachedImagesRef.current,
          ].slice(0, MAX_ATTACHED_IMAGES)
        : attachedImagesRef.current;
      // Session promotion can rekey this composer before React flushes the
      // functional updates below, so update the imperative snapshot first.
      valueRef.current = restoredDraft.value;
      attachedImagesRef.current = restoredImages;
      setValue((current) => {
        const restored = mergeRestoredSubmissionText(text, current);
        valueRef.current = restored;
        return restored;
      });
      setAtQuery(null);
      setHashQuery(null);
      setHistoryMenuOpen(false);
      if (images?.length) {
        setAttachedImages((current) => {
          const available = Math.max(0, MAX_ATTACHED_IMAGES - current.length);
          const restored = draftImagesToAttachedImages(images)
            .slice(0, available);
          const next = restored.length > 0 ? [...restored, ...current] : current;
          attachedImagesRef.current = next;
          return next;
        });
      }
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
        autoGrowTextarea(ta);
        scrollTextareaCaretIntoView(ta);
      });
    },
    // The caret goes after a draft that came back, so typing continues it.
    focus() {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    },
    insertText(text: string) {
      const ta = textareaRef.current;
      if (!ta) {
        setValue((v) => v + (v ? " " : "") + text);
        return;
      }
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      const before = ta.value.slice(0, start);
      const sep = before.length > 0 && !before.endsWith(" ") ? " " : "";
      replaceTextareaRange(ta, start, end, sep + text);
      setAtQuery(null);
      setHashQuery(null);
    },
    insertQuote(text: string) {
      const ta = textareaRef.current;
      if (!ta) {
        setValue((v) => v + quoteSeparator(v) + text);
        return;
      }
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      replaceTextareaRange(ta, start, end, quoteSeparator(ta.value.slice(0, start)) + text);
      setAtQuery(null);
      setHashQuery(null);
    },
    addImages(files: File[]) {
      processImageFiles(files);
    },
  }));

  const resetImageReads = useCallback(() => {
    imageReadsRef.current = { pending: 0 };
    setReadingImages(false);
    setFailedImages([]);
  }, []);

  const processImageFiles = useCallback(async (files: File[]) => {
    if (compact) return;
    const reads = imageReadsRef.current;
    const remaining = Math.max(
      0,
      MAX_ATTACHED_IMAGES - attachedImagesRef.current.length - reads.pending,
    );
    const imageFiles = files
      .filter((f) => f.type.startsWith("image/") && f.size <= MAX_ATTACHED_IMAGE_BYTES)
      .slice(0, remaining);
    if (!imageFiles.length) return;
    reads.pending += imageFiles.length;
    setReadingImages(true);
    const { images, failed } = await readImageFiles(imageFiles);
    if (reads !== imageReadsRef.current) return;
    reads.pending -= imageFiles.length;
    setReadingImages(reads.pending > 0);
    setFailedImages(failed);
    const newImages = images.map(({ file, ...image }) => ({ ...image, previewUrl: URL.createObjectURL(file) }));
    setAttachedImages((prev) => {
      const accepted = newImages.slice(0, Math.max(0, MAX_ATTACHED_IMAGES - prev.length));
      newImages.slice(accepted.length).forEach(revokeImagePreview);
      const next = [...prev, ...accepted];
      attachedImagesRef.current = next;
      return next;
    });
  }, [compact]);

  const handleFilePick = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    attachPickedFiles(e.target, onAttachFiles, processImageFiles);
  }, [onAttachFiles, processImageFiles]);

  const removeImage = useCallback((index: number) => {
    setAttachedImages((prev) => {
      const next = [...prev];
      const [removed] = next.splice(index, 1);
      if (removed) revokeImagePreview(removed);
      attachedImagesRef.current = next;
      return next;
    });
  }, []);

  const removeSessionReference = useCallback((id: string) => {
    setAttachedReferences((prev) => {
      const next = prev.filter((reference) => reference.id !== id);
      attachedReferencesRef.current = next;
      return next;
    });
  }, []);

  // A chip's tooltip: the project folder and when the session last changed,
  // the two facts a title alone does not tell.
  const referenceTooltip = useCallback((reference: SessionReferenceTarget) => {
    const project = reference.cwd ? reference.cwd.split(/[\\/]/).pop() ?? "" : "";
    const updated = reference.modified
      ? formatShortRelativeTime(reference.modified, locale, new Date())
      : "";
    return [project, updated].filter(Boolean).join(" · ") || referenceTitle(reference);
  }, [locale]);

  const clearImages = useCallback(() => {
    attachedImagesRef.current = [];
    setAttachedImages((prev) => {
      prev.forEach(revokeImagePreview);
      return [];
    });
  }, []);

  const clearInput = useCallback(() => {
    argumentCompletionRequestRef.current += 1;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    argumentCompletionSnapshotRef.current = null;
    argumentCompletionSuppressedRef.current = null;
    setArgumentCompletions([]);
    valueRef.current = "";
    setValue("");
    setAtQuery(null);
    setHashQuery(null);
    setHistoryMenuOpen(false);
    if (draftKey) clearDraft(draftKey);
    if (draftKeyRef.current && draftKeyRef.current !== draftKey) clearDraft(draftKeyRef.current);
    clearImages();
    resetImageReads();
    attachedReferencesRef.current = [];
    setAttachedReferences([]);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }, [clearImages, resetImageReads, draftKey]);

  useEffect(() => {
    if (!draftKey || draftKeyRef.current !== draftKey) return;
    setDraft(draftKey, {
      value,
      images: attachedImages.map(imageToDraftImage),
      references: attachedReferences,
    });
  }, [attachedImages, attachedReferences, draftKey, value]);

  useEffect(() => {
    const previousDraftKey = draftKeyRef.current;
    if (previousDraftKey === draftKey) return;
    resetImageReads();

    if (previousDraftKey) {
      setDraft(previousDraftKey, {
        value: valueRef.current,
        images: attachedImagesRef.current.map(imageToDraftImage),
        references: attachedReferencesRef.current,
      });
    }

    const draft = draftKey ? getDraft(draftKey) : null;
    draftKeyRef.current = draftKey;
    argumentCompletionRequestRef.current += 1;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    argumentCompletionSnapshotRef.current = null;
    argumentCompletionSuppressedRef.current = null;
    setArgumentCompletions([]);
    const nextValue = draft?.value ?? "";
    const nextImages = draftImagesToAttachedImages(draft?.images);
    const nextReferences = draft?.references ?? [];
    valueRef.current = nextValue;
    attachedImagesRef.current = nextImages;
    attachedReferencesRef.current = nextReferences;
    setValue(nextValue);
    setAttachedReferences(nextReferences);
    setAtQuery(null);
    setHashQuery(null);
    setHistoryMenuOpen(false);
    setAttachedImages((prev) => {
      prev.forEach(revokeImagePreview);
      return nextImages;
    });
  }, [draftKey, resetImageReads]);

  const resizeTextarea = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (ta.value || ta.dataset.suggestion) autoGrowTextarea(ta);
    else {
      ta.style.height = "auto";
      ta.style.overflowY = "hidden";
    }
  }, []);

  useLayoutEffect(resizeTextarea, [value, fontSize, uiFontFamily, uiWeight, resizeTextarea]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    let previousWidth = -1;
    const observer = new ResizeObserver(([entry]) => {
      // Height updates also notify the observer; remeasure on width changes,
      // and when a lower cap (a shorter viewport, a phone keyboard) clipped
      // text the last fit had shown without a scrollbar.
      const clipped = Boolean(ta.value) && ta.style.overflowY === "hidden" && ta.scrollHeight > ta.clientHeight;
      if (entry.contentRect.width === previousWidth && !clipped) return;
      previousWidth = entry.contentRect.width;
      resizeTextarea();
    });
    observer.observe(ta);
    // The cap follows the viewport's height, so a taller window lets a capped
    // draft grow again.
    window.addEventListener("resize", resizeTextarea);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resizeTextarea);
    };
  }, [resizeTextarea]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    // Shift+Enter on desktop, Enter on mobile keyboards: every newline the
    // textarea inserts arrives here, while IME confirmations and sends do not.
    // The new item and the numbers it shifts further down are one undoable edit.
    const continueList = (event: InputEvent) => {
      if (event.inputType !== "insertLineBreak" || !event.cancelable || event.defaultPrevented) return;
      if (event.isComposing || isComposingRef.current) return;
      const { selectionStart, selectionEnd } = ta;
      const edit = getMarkdownListContinuation(ta.value, selectionStart, selectionEnd);
      if (!edit) return;
      ta.setSelectionRange(edit.start, edit.end);
      if (!document.execCommand(edit.text ? "insertText" : "delete", false, edit.text)) {
        ta.setSelectionRange(selectionStart, selectionEnd);
        return; // The browser can still perform the original edit.
      }
      event.preventDefault();
      ta.setSelectionRange(edit.caret, edit.caret);
    };
    ta.addEventListener("beforeinput", continueList);
    return () => ta.removeEventListener("beforeinput", continueList);
  }, []);

  useEffect(() => {
    return () => {
      imageReadsRef.current = { pending: 0 };
      attachedImagesRef.current.forEach(revokeImagePreview);
    };
  }, []);

  useLayoutEffect(() => builtinCommandFocusEffect(builtinCommandPending, builtinCommandFocusRef), [builtinCommandPending]);

  const runBuiltinCommand = useCallback((msg: string): Promise<boolean> => runLockedBuiltinCommand(msg, {
    attachedImageCount: attachedImages.length,
    onBuiltinCommand,
    builtinCommandPendingRef,
    setBuiltinCommandPending,
    builtinCommandFocusRef,
    textareaRef,
    draftKeyRef,
    valueRef,
    attachedImagesRef,
    clearInput,
    holdStoredDraft,
  }), [attachedImages.length, clearInput, onBuiltinCommand]);

  const handleSend = useCallback(async () => {
    // An image still being read would miss its message and land in the next one.
    if (imageReadsRef.current.pending) return;
    await sendDraft({
      value,
      attachedImages,
      attachedReferencesRef,
      onAudioUnlock,
      isStreaming,
      runBuiltinCommand,
      clearInput,
      onSend,
    });
  }, [value, attachedImages, isStreaming, runBuiltinCommand, onSend, clearInput, onAudioUnlock]);

  // `/Users/` from the @ menu starts the draft with a slash while that menu goes on inside it.
  const slashQuery = !compact && !atQuery?.folder && value.startsWith("/") && !/\s/.test(value.slice(1))
    ? value.slice(1).toLowerCase()
    : null;

  const filteredSlashCommands = (() => {
    if (slashQuery === null) return [];
    const builtinCommands = isStreaming
      ? BUILTIN_SLASH_COMMANDS.filter((command) => command.availableWhileStreaming)
      : BUILTIN_SLASH_COMMANDS;
    const commands = [...builtinCommands, ...(slashCommands ?? [])];
    return filterSlashCommands(commands, slashQuery, t);
  })();

  const {
    commands: displayedSlashCommands,
    groups: groupedSlashCommands,
  } = buildSlashCommandLayout(filteredSlashCommands, skillDormancy, slashQuery ?? "");
  const {
    open: slashTokenOpen, index: slashActiveIndex, select: setSlashActiveIndex, close: closeSlashMenu,
  } = useTokenMenu(slashQuery, displayedSlashCommands.length);
  const slashMenuOpen = slashTokenOpen && showCompletionMenu(slashQuery, displayedSlashCommands.length, slashCommandsLoading);

  const slashCommandCountLabel = filteredSlashCommands.length === 1
    ? t(slashQuery ? "chat.match" : "chat.command")
    : t(slashQuery ? "chat.matches" : "chat.commands", { count: filteredSlashCommands.length });
  const hasInputText = Boolean(value.trim());
  const holdsMessages = isStreaming && awaitsAnswer;
  const shownSuggestion = !value && !isStreaming && !isCompacting && !extensionUiOpen && suggestion ? suggestion : null;
  const acceptSuggestion = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta || ta.value || !shownSuggestion) return;
    replaceTextareaRange(ta, 0, 0, shownSuggestion);
    requestAnimationFrame(() => autoGrowTextarea(ta));
  }, [shownSuggestion]);
  // A suggestion longer than a line wraps, and the empty box grows to it.
  useEffect(() => {
    const ta = textareaRef.current;
    if (ta && !ta.value) autoGrowTextarea(ta);
  }, [shownSuggestion]);
  const canQueueStreamingMessage = !holdsMessages && !readingImages && (hasInputText || attachedImages.length > 0 || attachedReferences.length > 0);
  const canSend = !readingImages && (hasInputText || attachedImages.length > 0);
  const canSendToSideChat = !readingImages && hasInputText && !attachedImages.length;
  const stackedComposer = stacksComposerLayout(compact, isMobile, isStreaming);
  // A phone has no Esc, and its controls strip is folded (and gone with the
  // keyboard up), so its Stop sits in the run's row instead.
  const stopInRunRow = stackedComposer && !compact;
  // Beside Stop the run's labels may not fit the line (Russian at 360px, most
  // languages at 320px): a button then gives way, and its label wraps out of the
  // one line it shows, leaving the icon.
  const runButtonFit: React.CSSProperties = stopInRunRow
    ? { flexWrap: "wrap", justifyContent: "center", height: 36, minWidth: 38, padding: "0 12px", overflow: "hidden", whiteSpace: "nowrap" }
    : { padding: "7px 12px" };
  const runIconHeight = stopInRunRow ? 34 : 12;
  // Warn when images are attached but the selected model is known not to accept
  // image input (#584), including a resolved default. Unknown models stay silent.
  const showImageUnsupportedWarning = (
    attachedImages.length > 0
    && !modelSupportsImageInput(model, modelList)
    && !imageWarningDismissed
  );
  useEffect(() => {
    if (attachedImages.length === 0) setImageWarningDismissed(false);
  }, [attachedImages.length]);

  // ── @ file autocomplete ──────────────────────────────────────────────────
  // Recomputed from the text before the caret on every change/caret move.
  // Disabled entirely when there is no cwd (new session without a directory).
  const updateAtQuery = useCallback((text: string, cursor: number | null) => {
    if (!cwd) {
      setAtQuery(null);
      return;
    }
    const pos = cursor ?? text.length;
    const picked = pickedFileRef.current;
    if (picked && text.slice(0, pos) === `${picked.before}${picked.inserted} `) {
      setAtQuery(null);
      return;
    }
    pickedFileRef.current = undefined;
    setAtQuery((previous) => nextAtQuery(
      picked ? { start: picked.before.length, query: "", quoted: false, folder: picked } : previous, text, pos,
    ));
  }, [cwd]);

  const updateHashQuery = useCallback((text: string, cursor: number | null) => {
    const pos = cursor ?? text.length;
    setHashQuery(extractHashQuery(text.slice(0, pos)));
  }, []);

  const atQueryText = atQuery?.query ?? null;
  // A token naming a directory as the filesystem has it (`../`, `./`, `~/`,
  // absolute) lists that directory on demand (app/api/file-index/browse)
  // instead of filtering the project index.
  const atPathQuery = atQueryText !== null && isOutsideCwdPathQuery(atQueryText) ? atQueryText : null;
  const atLocalMatches: FileIndexEntry[] = React.useMemo(() => (
    atQueryText !== null && atPathQuery === null && fileIndex && fileIndex.cwd === cwd
      ? filterFileEntries(fileIndex.entries, atQueryText)
      : []
  ), [atQueryText, atPathQuery, fileIndex, cwd]);

  // When the client index is truncated (repo larger than the index cap),
  // local filtering cannot see deep files, so queries are also ranked
  // server-side against the full listing. Local matches render immediately
  // and are replaced when the (debounced) server result for the current
  // query arrives; stale responses are ignored via the query/cwd tag.
  const needsServerSearch = Boolean(atPathQuery === null && atQueryText && fileIndex?.truncated && fileIndex.cwd === cwd);
  // A failed search leaves the local matches up; the next keystroke retries.
  const indexSearch = useDebouncedQuery<{ matches?: FileIndexEntry[] }>(
    needsServerSearch && cwd && atQueryText
      ? `/api/file-index?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(atQueryText)}`
      : null,
  );
  const serverResultInUse = indexSearch.data !== null;

  // Debounced like the index search: one request per paused prefix, under the
  // prefix as typed. While the next one is in flight, the previous listing
  // narrows by the segment begun when it listed the same directory, so typing
  // on inside a directory never blanks the menu.
  const pathListing = useDebouncedQuery<PathListingResponse>(
    atPathQuery !== null && cwd
      ? `/api/file-index/browse?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(atPathQuery)}`
      : null,
  );
  const pathListingData = pathListing.data;
  const lastPathListing = useRef<{ cwd: string; query: string; data: PathListingResponse } | null>(null);
  useEffect(() => {
    if (pathListingData && atPathQuery !== null && cwd) lastPathListing.current = { cwd, query: atPathQuery, data: pathListingData };
  }, [pathListingData, atPathQuery, cwd]);

  // The menu shows AT_RESULT_LIMIT rows like the index does; a listing with
  // more keeps its count for the label.
  const atMatches: FileIndexEntry[] = React.useMemo(() => {
    if (atPathQuery !== null) {
      // Another session's `../` is another folder: only this cwd's listing narrows.
      const last = lastPathListing.current?.cwd === cwd ? lastPathListing.current : null;
      const entries = pathListingData?.entries ?? narrowPathListing(atPathQuery, last);
      return entries.slice(0, AT_RESULT_LIMIT);
    }
    return serverResultInUse && indexSearch.data ? indexSearch.data.matches ?? [] : atLocalMatches;
  }, [atPathQuery, pathListingData, serverResultInUse, indexSearch.data, atLocalMatches, cwd]);
  const atMatchCount = atPathQuery !== null && pathListingData ? pathListingData.entries?.length ?? 0 : atMatches.length;
  // A listing's own answer counts every match, not just the rows the menu
  // shows; only the server's cap makes that count a lower bound.
  const atMatchCountCapped = atPathQuery !== null && Boolean(pathListingData?.truncated);

  // Open/reset the menu whenever the @token appears or changes (as the slash
  // menu does: Escape closes it, the next keystroke re-opens it).
  const atTokenKey = atQuery === null ? null : `${atQuery.start}:${atQuery.quoted ? 1 : 0}:${atQuery.query}`;
  const {
    open: atMenuOpen, index: atActiveIndex, select: setAtActiveIndex, close: closeAtMenu,
  } = useTokenMenu(atTokenKey, atMatches.length);

  // Fetch the file index when the menu opens. The server caches per cwd for
  // ~10s, so re-opening refreshes cheaply; while typing nothing refetches.
  // A path query never reads it: the index holds only the cwd's files.
  const atIndexTokenActive = atQuery !== null && atPathQuery === null;
  useEffect(() => {
    if (!atIndexTokenActive || !cwd) return;
    const meta = fileIndexMetaRef.current;
    if (meta && meta.cwd === cwd && Date.now() - meta.fetchedAt < 10_000) return;
    if (fileIndexFetchingRef.current === cwd) return;
    fileIndexFetchingRef.current = cwd;
    const fetchCwd = cwd;
    setFileIndexLoading(true);
    fetch(`/api/file-index?cwd=${encodeURIComponent(fetchCwd)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`file index failed: ${res.status}`);
        return res.json() as Promise<{ files?: string[]; truncated?: boolean }>;
      })
      .then((data) => {
        setFileIndex({ cwd: fetchCwd, entries: buildEntriesFromFiles(data.files ?? []), truncated: !!data.truncated });
        fileIndexMetaRef.current = { cwd: fetchCwd, fetchedAt: Date.now() };
      })
      .catch(() => {
        // Leave any previous index in place; next open retries.
        fileIndexMetaRef.current = null;
      })
      .finally(() => {
        fileIndexFetchingRef.current = null;
        setFileIndexLoading(false);
      });
  }, [atIndexTokenActive, cwd]);

  // ── # session autocomplete ──────────────────────────────────────────────
  // The composer's project root (from the catalogue) ranks that project's
  // sessions first, as OpenCode ranks its @ session search.
  const currentProjectRoot = React.useMemo(() => {
    if (!cwd || !hashSessions) return undefined;
    return hashSessions.find((s) => s.cwd === cwd)?.projectRoot ?? undefined;
  }, [cwd, hashSessions]);

  const hashMatches: SessionInfo[] = React.useMemo(() => (
    hashQuery !== null && hashSessions
      ? filterSessionEntries(hashSessions, hashQuery.query, HASH_RESULT_LIMIT, currentProjectRoot)
      : []
  ), [hashQuery, hashSessions, currentProjectRoot]);

  const hashTokenKey = hashQuery === null ? null : `${hashQuery.start}:${hashQuery.query}`;
  const {
    open: hashTokenOpen, index: hashActiveIndex, select: setHashActiveIndex, close: closeHashMenu,
  } = useTokenMenu(hashTokenKey, hashMatches.length);
  const hashMenuOpen = hashTokenOpen && showCompletionMenu(hashQuery?.query ?? null, hashMatches.length, hashLoading);

  // Load from the token, not the visible rows: a pasted #query needs the
  // catalogue before it can have a match. Esc still dismisses that token.
  // Each opening takes the sidebar's list as it is then.
  useEffect(() => {
    if (!hashTokenOpen || hashFetchingRef.current) return;
    hashFetchingRef.current = true;
    setHashLoading(true);
    readListedSessions()
      .then(setHashSessions)
      .catch(() => {
        // Leave the menu empty; the next open retries.
      })
      .finally(() => {
        hashFetchingRef.current = false;
        setHashLoading(false);
      });
  }, [hashTokenOpen]);

  const applyHashCompletion = useCallback((session: SessionInfo) => {
    if (!hashQuery) return;
    const ta = textareaRef.current;
    const caret = ta?.selectionStart ?? value.length;
    // The query leaves the draft by state, not by typing it out: the chip takes
    // its place, and a native edit here raced the controlled value (the text
    // came back on the next render).
    const next = `${value.slice(0, hashQuery.start)}${value.slice(caret)}`;
    valueRef.current = next;
    setValue(next);
    if (ta) {
      ta.value = next;
      ta.setSelectionRange(hashQuery.start, hashQuery.start);
    }
    closeHashMenu();
    addSessionReference({
      id: session.id,
      title: session.name || session.firstMessage || session.id,
      cwd: session.cwd,
      modified: session.modified,
    });
  }, [hashQuery, addSessionReference, value, closeHashMenu]);

  useEffect(() => {
    hashItemRefs.current.length = hashMatches.length;
  }, [hashMatches.length]);

  useEffect(() => {
    if (!hashMenuOpen || extensionUiOpen) return;
    hashItemRefs.current[hashActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [hashActiveIndex, hashMenuOpen, extensionUiOpen]);

  useLayoutEffect(() => {
    if (!hashMenuOpen || hashQuery === null || extensionUiOpen) {
      setHashMenuMaxHeight(null);
      return;
    }
    const menu = hashMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      setHashMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [hashMenuOpen, hashQuery, extensionUiOpen]);

  const applyAtCompletion = useCallback((entry: FileIndexEntry) => {
    if (!atQuery) return;
    const ta = textareaRef.current;
    if (!ta) return;
    const cursor = ta.selectionStart ?? ta.value.length;
    // Completing inside a quoted token ("my dir/… with the caret before the
    // closing quote): replace that old quote too, since the insertion has one.
    const replaceEnd = cursor + (atQuery.quoted && ta.value[cursor] === '"' ? 1 : 0);
    const insert = buildAtInsertText(entry.path, entry.isDir, atQuery.quoted);
    const newPos = atQuery.start + insert.cursorOffset;
    replaceTextareaRange(ta, atQuery.start, replaceEnd, insert.text, insert.cursorOffset);
    // The native input event updates the controlled value. Re-derive using the
    // adjusted caret because quoted directories place it before the last quote.
    const before = ta.value.slice(0, atQuery.start);
    pickedFileRef.current = entry.isDir ? undefined : { before, inserted: insert.text.trimEnd() };
    const folder = entry.isDir ? { before, inserted: insert.text.slice(0, insert.cursorOffset) } : undefined;
    setAtQuery(nextAtQuery(folder ? { ...atQuery, folder } : null, ta.value, newPos));
  }, [atQuery]);

  useEffect(() => {
    atItemRefs.current.length = atMatches.length;
  }, [atMatches.length]);

  useLayoutEffect(() => {
    if (!argumentCompletionVisible || extensionUiOpen) {
      setArgumentCompletionMaxHeight(null);
      return;
    }
    const menu = argumentCompletionMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (height) => setArgumentCompletionMaxHeight((current) => current === height ? current : height));
  }, [argumentCompletionVisible, extensionUiOpen]);

  useEffect(() => {
    if (argumentCompletionVisible) argumentCompletionItemRefs.current[argumentCompletionIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [argumentCompletionIndex, argumentCompletionVisible]);

  useEffect(() => {
    if (!atMenuOpen) return;
    atItemRefs.current[atActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [atActiveIndex, atMenuOpen]);

  useEffect(() => {
    if (historyActiveIndex >= inputHistory.length) {
      setHistoryActiveIndex(Math.max(0, inputHistory.length - 1));
    }
  }, [inputHistory.length, historyActiveIndex]);

  useEffect(() => {
    historyItemRefs.current.length = inputHistory.length;
  }, [inputHistory.length]);

  useEffect(() => {
    if (!historyMenuOpen || extensionUiOpen) return;
    historyItemRefs.current[historyActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [historyActiveIndex, historyMenuOpen, extensionUiOpen]);

  const invalidateArgumentCompletion = useCallback(() => {
    argumentCompletionRequestRef.current += 1;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    argumentCompletionSnapshotRef.current = null;
    setArgumentCompletions([]);
    setArgumentCaretRevision((revision) => revision + 1);
  }, []);

  useEffect(() => {
    const textarea = textareaRef.current;
    // Runs after every keystroke. Set state only when there is something to
    // clear: a new [] each time queues a normal-priority render that fast key
    // events never let finish, and after 50 keystroke commits with it waiting
    // React throws "Maximum update depth exceeded" from the next onChange,
    // which loses that keystroke's character.
    if (argumentCompletionsRef.current.length > 0) setArgumentCompletions([]);
    argumentCompletionSnapshotRef.current = null;
    argumentCompletionAbortRef.current?.abort();
    argumentCompletionAbortRef.current = null;
    argumentCompletionRequestSnapshotRef.current = null;
    if (!onGetArgumentCompletions || !draftKey || extensionUiOpen || isComposingRef.current || !textarea) return;
    const snapshot = argumentCompletionSnapshotKey(value, textarea.selectionStart, textarea.selectionEnd, draftKey);
    if (argumentCompletionIsSuppressed(snapshot, argumentCompletionSuppressedRef.current) || textarea.selectionStart !== textarea.selectionEnd) return;
    const target = getArgumentCompletionTarget(value, textarea.selectionStart);
    if (!target || !slashCommands?.some((command) => command.name === target.commandName && command.source === "extension")) return;
    const requestId = ++argumentCompletionRequestRef.current;
    const controller = new AbortController();
    argumentCompletionAbortRef.current = controller;
    argumentCompletionRequestSnapshotRef.current = snapshot;
    const timer = window.setTimeout(() => {
      onGetArgumentCompletions(target.commandName, target.prefix, controller.signal).then((items) => {
        const current = textareaRef.current;
        const currentSnapshot = current && argumentCompletionSnapshotKey(current.value, current.selectionStart, current.selectionEnd, draftKeyRef.current);
        const isCurrentRequest = ownsArgumentCompletionRequest(
          requestId,
          argumentCompletionRequestRef.current,
          controller,
          argumentCompletionAbortRef.current,
        );
        if (isCurrentRequest) {
          argumentCompletionRequestSnapshotRef.current = null;
          argumentCompletionAbortRef.current = null;
        }
        if (!isCurrentRequest || controller.signal.aborted || isComposingRef.current || currentSnapshot !== snapshot) return;
        argumentCompletionSnapshotRef.current = snapshot;
        setArgumentCompletions(items ?? []);
        setArgumentCompletionIndex(0);
      }).catch(() => {
        const isCurrentRequest = ownsArgumentCompletionRequest(
          requestId,
          argumentCompletionRequestRef.current,
          controller,
          argumentCompletionAbortRef.current,
        );
        if (isCurrentRequest) {
          argumentCompletionRequestSnapshotRef.current = null;
          argumentCompletionAbortRef.current = null;
        }
        if (isCurrentRequest && !controller.signal.aborted) setArgumentCompletions([]);
      });
    }, 100);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (argumentCompletionAbortRef.current === controller) {
        argumentCompletionAbortRef.current = null;
        argumentCompletionRequestSnapshotRef.current = null;
      }
    };
  }, [value, draftKey, slashCommands, onGetArgumentCompletions, extensionUiOpen, argumentCaretRevision]);

  const applyArgumentCompletion = useCallback((item: { value: string; label: string; description?: string }) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const caret = textarea.selectionStart;
    const snapshot = argumentCompletionSnapshotKey(textarea.value, caret, textarea.selectionEnd, draftKeyRef.current);
    if (argumentCompletionSnapshotRef.current !== snapshot || caret !== textarea.selectionEnd) return;
    const target = getArgumentCompletionTarget(textarea.value, caret);
    if (!target) return;
    replaceArgumentCompletion(textarea, target, item.value, draftKeyRef.current, (snapshot) => {
      argumentCompletionSuppressedRef.current = snapshot;
    });
    setValue(textarea.value);
    setArgumentCompletions([]);
    requestAnimationFrame(() => {
      textarea.focus();
      autoGrowTextarea(textarea);
    });
  }, []);

  const applyHistoryInput = useCallback((text: string) => {
    setValue(text);
    setHistoryMenuOpen(false);
    setHistoryActiveIndex(0);
    setAtQuery(null);
    setHashQuery(null);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(text.length, text.length);
      autoGrowTextarea(ta);
      scrollTextareaCaretIntoView(ta);
    });
  }, []);

  const applySlashCommand = useCallback((command: SlashCommandPaletteItem) => {
    const nextValue = `/${command.name} `;
    setValue(nextValue);
    closeSlashMenu();
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(nextValue.length, nextValue.length);
      autoGrowTextarea(ta);
    });
  }, [closeSlashMenu]);

  const sendToSideChat = useCallback(() => {
    const text = value.trim();
    if (!text || attachedImages.length || imageReadsRef.current.pending || !onSideChat) return;
    // Before clearInput(), which drops the chips.
    const message = withSessionReferences(text, attachedReferencesRef.current);
    clearInput();
    onSideChat(message);
  }, [value, attachedImages, onSideChat, clearInput]);

  const sendQueued = useCallback((mode: "steer" | "followup") => {
    if (imageReadsRef.current.pending) return;
    queueDraft(mode, {
      value,
      attachedImages,
      attachedReferencesRef,
      onAudioUnlock,
      runBuiltinCommand,
      clearInput,
      handleSend,
      onBuiltinCommand,
      onPromptWithStreamingBehavior,
      onSteer,
      onFollowUp,
      awaitsAnswer: holdsMessages,
    });
  }, [value, attachedImages, onBuiltinCommand, onPromptWithStreamingBehavior, onSteer, onFollowUp, holdsMessages, clearInput, onAudioUnlock, runBuiltinCommand, handleSend]);

  const getNextSlashIndex = useCallback((direction: "up" | "down" | "left" | "right") => {
    const lastIndex = displayedSlashCommands.length - 1;
    if (lastIndex < 0) return 0;

    if (direction === "left") return Math.max(0, slashActiveIndex - 1);
    if (direction === "right") return Math.min(lastIndex, slashActiveIndex + 1);

    const currentNode = slashItemRefs.current[slashActiveIndex];
    if (!currentNode) {
      return direction === "down"
        ? Math.min(lastIndex, slashActiveIndex + 1)
        : Math.max(0, slashActiveIndex - 1);
    }

    const currentRect = currentNode.getBoundingClientRect();
    const currentX = currentRect.left + currentRect.width / 2;
    const currentY = currentRect.top + currentRect.height / 2;
    let bestIndex = -1;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let index = 0; index <= lastIndex; index += 1) {
      if (index === slashActiveIndex) continue;
      const node = slashItemRefs.current[index];
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      const candidateY = rect.top + rect.height / 2;
      const verticalDelta = candidateY - currentY;
      if (direction === "down" ? verticalDelta <= 4 : verticalDelta >= -4) continue;

      const candidateX = rect.left + rect.width / 2;
      const score = Math.abs(verticalDelta) * 1000 + Math.abs(candidateX - currentX);
      if (score < bestScore) {
        bestIndex = index;
        bestScore = score;
      }
    }

    if (bestIndex >= 0) return bestIndex;
    return direction === "down"
      ? Math.min(lastIndex, slashActiveIndex + 1)
      : Math.max(0, slashActiveIndex - 1);
  }, [displayedSlashCommands.length, slashActiveIndex]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      const nativeEvent = e.nativeEvent;
      const textarea = textareaRef.current;
      // The argument completion's snapshot of the draft and caret: whether the results shown
      // are for where the caret is now, and what Esc suppresses.
      const argumentSnapshot = () => textarea
        && argumentCompletionSnapshotKey(textarea.value, textarea.selectionStart, textarea.selectionEnd, draftKeyRef.current);
      const currentArgumentSnapshot = argumentSnapshot();
      const action = composerKeyAction({
        key: e.key,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        isInterrupt: isInterruptKey(nativeEvent),
        isComposing: isComposingRef.current || nativeEvent.isComposing || nativeEvent.keyCode === 229,
      }, {
        now: Date.now(),
        lastCompositionEndAt: lastCompositionEndAtRef.current,
        isMobile,
        enterSendMode,
        isStreaming,
        extensionUiOpen,
        extensionUiWaiting,
        canSteer: Boolean(onSteer),
        canFollowUp: Boolean(onFollowUp),
        canAbort: Boolean(onAbort),
        canScrollTranscript: Boolean(onScrollTranscript),
        draftScrolls: () => Boolean(textarea?.value && textarea.scrollHeight > textarea.clientHeight),
        argumentCompletionOwnsEscape: () => {
          const target = textarea && getArgumentCompletionTarget(textarea.value, textarea.selectionStart);
          const commandHasCompleter = target && onGetArgumentCompletions
            && slashCommands?.some((command) => command.name === target.commandName && command.source === "extension");
          const snapshot = currentArgumentSnapshot;
          return argumentCompletionOwnsEscape({
            visibleResults: Boolean(snapshot && argumentCompletionSnapshotRef.current === snapshot && argumentCompletions.length > 0),
            pendingRequest: Boolean(commandHasCompleter && argumentCompletionRequestSnapshotRef.current === snapshot && argumentCompletionAbortRef.current),
            snapshot,
            suppressedSnapshot: argumentCompletionSuppressedRef.current,
          });
        },
        argumentCompletions: {
          open: true,
          index: argumentCompletionIndex,
          items: currentArgumentSnapshot && argumentCompletionSnapshotRef.current === currentArgumentSnapshot ? argumentCompletions : [],
        },
        history: { open: historyMenuOpen, index: historyActiveIndex, items: inputHistory },
        slash: { open: slashMenuOpen && slashQuery !== null, selected: displayedSlashCommands[slashActiveIndex] },
        at: { open: atMenuOpen && atQuery !== null, index: atActiveIndex, items: atMatches },
        hash: { open: hashMenuOpen && hashQuery !== null, index: hashActiveIndex, items: hashMatches },
        suggestionShown: Boolean(shownSuggestion),
        value,
      });
      if (action.type === "native") {
        // Tab nests the Markdown list items the selection touches; anywhere
        // else the key keeps its native focus move. Shift+Tab moves them back
        // out one level. The menus above have already taken their keys.
        const composingNow = isComposingRef.current || nativeEvent.isComposing || nativeEvent.keyCode === 229;
        if (e.key === "Tab" && !composingNow && !extensionUiOpen && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const ta = e.currentTarget;
          const indentEdit = getMarkdownListIndentEdit(
            ta.value,
            ta.selectionStart,
            ta.selectionEnd,
            e.shiftKey ? "outdent" : "indent",
          );
          if (indentEdit) {
            e.preventDefault();
            replaceTextareaRange(ta, indentEdit.start, indentEdit.end, indentEdit.text);
            ta.setSelectionRange(indentEdit.selectionStart, indentEdit.selectionEnd);
            scrollTextareaCaretIntoView(ta);
          }
        }
        return;
      }
      e.preventDefault();
      switch (action.type) {
        case "prevent":
          return;
        case "acceptSuggestion":
          acceptSuggestion();
          return;
        case "dismissSuggestion":
          if (shownSuggestion) onDismissSuggestion?.(shownSuggestion);
          return;
        case "dismissArgumentCompletion":
          if (currentArgumentSnapshot) argumentCompletionSuppressedRef.current = currentArgumentSnapshot;
          invalidateArgumentCompletion();
          return;
        case "selectArgumentCompletion":
          setArgumentCompletionIndex(action.index);
          return;
        case "applyArgumentCompletion":
          applyArgumentCompletion(argumentCompletions[action.index]);
          return;
        case "selectHistory":
          setHistoryActiveIndex(action.index);
          return;
        case "closeHistory":
          setHistoryMenuOpen(false);
          return;
        case "applyHistory":
          applyHistoryInput(inputHistory[action.index]);
          return;
        case "openHistory":
          closeSlashMenu();
          closeAtMenu();
          closeHashMenu();
          setHistoryActiveIndex(inputHistory.length - 1);
          setHistoryMenuOpen(true);
          return;
        case "moveSlash":
          setSlashActiveIndex(getNextSlashIndex(action.direction));
          return;
        case "closeSlash":
          closeSlashMenu();
          return;
        case "applySlash":
          applySlashCommand(displayedSlashCommands[slashActiveIndex]);
          return;
        case "sendSlash":
          closeSlashMenu();
          void handleSend();
          return;
        case "selectAt":
          setAtActiveIndex(action.index);
          return;
        case "closeAt":
          closeAtMenu();
          return;
        case "applyAt":
          applyAtCompletion(atMatches[action.index]);
          return;
        case "selectHash":
          setHashActiveIndex(action.index);
          return;
        case "closeHash":
          closeHashMenu();
          return;
        case "applyHash":
          void applyHashCompletion(hashMatches[action.index]);
          return;
        case "scrollTranscript":
          onScrollTranscript?.(action.direction);
          return;
        case "abort":
          onAbort?.();
          return;
        case "queue":
          sendQueued(action.mode);
          return;
        case "send":
          void handleSend();
          return;
      }
    },
    [isMobile, enterSendMode, isStreaming, onSteer, onFollowUp, onAbort, onScrollTranscript, extensionUiOpen, extensionUiWaiting, argumentCompletions, argumentCompletionIndex, applyArgumentCompletion, onGetArgumentCompletions, slashCommands, invalidateArgumentCompletion, slashMenuOpen, slashQuery, displayedSlashCommands, slashActiveIndex, applySlashCommand, sendQueued, handleSend, getNextSlashIndex, atMenuOpen, atQuery, atMatches, atActiveIndex, applyAtCompletion, hashMenuOpen, hashQuery, hashMatches, hashActiveIndex, applyHashCompletion, historyMenuOpen, inputHistory, historyActiveIndex, applyHistoryInput, shownSuggestion, acceptSuggestion, onDismissSuggestion, value, closeSlashMenu, closeAtMenu, closeHashMenu, setSlashActiveIndex, setAtActiveIndex, setHashActiveIndex]
  );

  const handleInput = useCallback(() => {
    pendingPasteRef.current = null;
    const ta = textareaRef.current;
    if (!ta) return;
    autoGrowTextarea(ta);
  }, []);

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => pasteIntoComposer(e, {
    compact,
    processImageFiles,
    onAttachFiles,
    pendingPasteRef,
    valueRef,
    setValue,
    setHistoryMenuOpen,
    updateAtQuery,
    updateHashQuery,
  }), [compact, processImageFiles, onAttachFiles, updateAtQuery, updateHashQuery]);

  useEffect(() => {
    if (slashQuery === null) {
      slashCommandsRequestedRef.current = false;
      return;
    }
    if (!slashCommandsRequestedRef.current && onLoadSlashCommands) {
      slashCommandsRequestedRef.current = true;
      Promise.resolve(onLoadSlashCommands()).catch(() => {
        slashCommandsRequestedRef.current = false;
      });
    }
  }, [slashQuery, onLoadSlashCommands]);

  // Lazy-load skill dormancy (disable-model-invocation) each time the slash
  // palette opens, so toggles made in the skills panel are reflected on the
  // next open. Failures degrade silently to the unannotated palette.
  useEffect(() => {
    if (!slashTokenOpen || !cwd) return;
    const requestCwd = cwd;
    let cancelled = false;
    setSkillDormancyState({ cwd: requestCwd, values: {} });
    fetch(`/api/skills?cwd=${encodeURIComponent(requestCwd)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`skills fetch failed: ${res.status}`);
        return res.json() as Promise<Partial<SkillsResponse>>;
      })
      .then((data) => {
        if (cancelled) return;
        const dormancy: Record<string, boolean> = {};
        for (const skill of data.skills ?? []) dormancy[skill.name] = skill.disableModelInvocation;
        setSkillDormancyState({ cwd: requestCwd, values: dormancy });
      })
      .catch(() => {
        if (!cancelled) setSkillDormancyState({ cwd: requestCwd, values: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [slashTokenOpen, cwd]);

  useEffect(() => {
    slashItemRefs.current.length = displayedSlashCommands.length;
  }, [displayedSlashCommands.length]);

  useEffect(() => {
    if (!slashMenuOpen || extensionUiOpen) return;
    slashItemRefs.current[slashActiveIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [slashActiveIndex, slashMenuOpen, extensionUiOpen]);

  // extensionUiOpen too: the menu mounts again once an extension's dialog closes.
  useLayoutEffect(() => {
    if (!slashMenuOpen || slashQuery === null || extensionUiOpen) {
      setSlashMenuMaxHeight(null);
      return;
    }
    const menu = slashMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      setSlashMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [slashMenuOpen, slashQuery, extensionUiOpen]);

  useLayoutEffect(() => {
    if (!atMenuOpen || atQuery === null || extensionUiOpen) {
      setAtMenuMaxHeight(null);
      return;
    }
    const menu = atMenuRef.current;
    if (!menu) return;
    return subscribeUpwardMenuMaxHeight(menu, (nextHeight) => {
      setAtMenuMaxHeight((current) => current === nextHeight ? current : nextHeight);
    });
  }, [atMenuOpen, atQuery, extensionUiOpen]);

  // Build model options: prefer modelList (has provider info), fallback to modelNames
  const modelOptions: ModelSelectorOption[] = (() => {
    if (modelList && modelList.length > 0) {
      return modelList.map((m) => ({ provider: m.provider, providerName: m.providerName, modelId: m.id, name: m.name, label: m.label }));
    }
    return Object.entries(modelNames ?? {}).map(([modelId, name]) => ({
      provider: model?.provider ?? "unknown",
      modelId,
      name,
    }));
  })();

  const compactSavedTokens = compactResult
    ? Math.max(0, compactResult.tokensBefore - compactResult.estimatedTokensAfter)
    : 0;
  const compactResultText = compactResult
    ? `${compactResult.reason && compactResult.reason !== "manual" ? `${compactResult.reason[0].toUpperCase()}${compactResult.reason.slice(1)} ` : t("chat.compacted")} ${formatCompactCount(compactResult.tokensBefore)} -> ${formatCompactCount(compactResult.estimatedTokensAfter)} tokens (${t("chat.tokensSaved", { saved: formatCompactCount(compactSavedTokens) })})`
    : null;
  const resolvedThinkingLevel = thinkingLevel && thinkingLevel !== "auto" ? thinkingLevel : null;
  const thinkingDisplayLabel = (() => {
    const lvl = resolvedThinkingLevel ?? "auto";
    if (lvl === "auto" || !thinkingLevelMap) return lvl;
    return thinkingLevelMap[lvl] ?? lvl;
  })();
  const rawToolPresetLabel = Object.entries(TOOL_PRESET_MAP).find(([, v]) => v === (toolPreset ?? "configured"))?.[0] ?? "configured";
  const toolPresetLabel = rawToolPresetLabel === "chat-only" ? t("chat.chatOnly") : rawToolPresetLabel;

  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (toolDropdownRef.current && !toolDropdownRef.current.contains(e.target as Node)) {
        setToolDropdownOpen(false);
      }
      if (thinkingDropdownRef.current && !thinkingDropdownRef.current.contains(e.target as Node)) {
        setThinkingDropdownOpen(false);
      }
      if (controlsMenuRef.current && !controlsMenuRef.current.contains(e.target as Node)) {
        setControlsMenuOpen(false);
      }
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node) && !textareaRef.current?.contains(e.target as Node)) {
        setHistoryMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  useEffect(() => {
    if (!isStreaming) return;
    setToolDropdownOpen(false);
  }, [isStreaming]);

  // Set in the commit that swaps Stop for Compact, before any click can reach it.
  const runEndedAtRef = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    if (!isStreaming) return;
    return () => { runEndedAtRef.current = performance.now(); };
  }, [isStreaming]);
  const isStrayClick = (e: React.MouseEvent) => isRunEndStrayClick(e.detail, performance.now() - runEndedAtRef.current);

  useEffect(() => {
    if (!isMobile) setControlsMenuOpen(false);
  }, [isMobile]);



  return (
    <fieldset
      disabled={builtinCommandPending}
      aria-busy={builtinCommandPending}
      className={compact ? undefined : "chat-input-shell"}
      style={{
        // Never taller than the chat: a short window shrinks the queue first (#1428).
        ...(compact ? { flexShrink: 0 } : { display: "flex", flexDirection: "column", minHeight: 0 }),
        minWidth: 0,
        margin: 0,
        border: 0,
        background: "transparent",
        padding: compact ? 0 : "0 16px 8px",
        // The transcript's right side: its 16px padding, the ChatMinimap's 36px
        // on a desktop, and its scrollbar's gutter, measured by ChatWindow (#1991).
        paddingRight: compact ? 0 : `calc(${isMobile ? 16 : 52}px + var(--chat-scrollbar, 0px))`,
        opacity: builtinCommandPending ? 0.5 : 1,
        transition: "opacity 0.15s",
      }}
    >
      {/* Hidden file input. No `capture`: phones still offer the photo library and camera. */}
      {!compact && <input
        ref={fileInputRef}
        type="file"
        accept={onAttachFiles ? undefined : "image/*"}
        multiple
        style={{ display: "none" }}
        onChange={handleFilePick}
      />}
      <div style={{ ...(compact ? undefined : { display: "flex", flexDirection: "column", minHeight: 0, width: "100%" }), maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto" }}>
        {showReconnectNotice && (
          <ModelNoticeBanner tone="warning" title={t("chat.disconnected")} body={t("chat.reconnecting")} />
        )}
        <MissingCwdBanner cwd={missingCwd} onLink={onLinkMissingCwd} onFork={onForkMissingCwd} />
        <ModelErrorBanner error={modelError} />
        <ModelScopeWarningBanner warnings={modelScopeWarnings} />
        {failedImages.length > 0 && (
          <ModelNoticeBanner tone="warning" title={t("files.imageLoadFailed")} body={failedImages.join(", ")} onClose={() => setFailedImages([])} />
        )}
        {showImageUnsupportedWarning && (() => {
          const entry = modelList?.find((m) => m.provider === model?.provider && m.id === model?.modelId);
          return (
            <ModelNoticeBanner
              tone="warning"
              title={t("chat.imageNotSupportedTitle")}
              body={t("chat.imageNotSupportedBody", { model: entry?.name || model?.modelId || "" })}
              onClose={() => setImageWarningDismissed(true)}
            />
          );
        })()}
        {/* Queued steering / follow-up messages (delivered by pi on upcoming turns) */}
        {((queuedMessages?.steering.length ?? 0) + (queuedMessages?.followUp.length ?? 0)) > 0 && (
          <div style={{
            display: "flex",
            flexDirection: "column",
            minHeight: 72, // the header and one whole row
            marginBottom: 8,
            border: "1px solid var(--border)",
            borderRadius: 6,
            background: "var(--bg-panel)",
            padding: "5px 0",
          }}>
            <div style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: "2px 8px 4px 10px",
            }}>
              <span style={{
                fontSize: 10,
                fontFamily: "var(--font-mono)",
                color: "var(--text-dim)",
                textTransform: "uppercase",
                letterSpacing: 0.4,
              }}>
                {t("chat.queued", { count: (queuedMessages?.steering.length ?? 0) + (queuedMessages?.followUp.length ?? 0) })}
              </span>
              {onRecallQueue && (
                <button
                  onClick={onRecallQueue}
                   title={t("chat.recallTitle")}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "4px 12px",
                    fontSize: 12,
                    color: "var(--text)",
                    background: "transparent",
                    border: "1px solid var(--border)",
                    borderRadius: 7,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = "var(--bg-hover)";
                    e.currentTarget.style.borderColor = "color-mix(in srgb, var(--accent) 45%, var(--border))";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "transparent";
                    e.currentTarget.style.borderColor = "var(--border)";
                  }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="9 14 4 9 9 4" />
                    <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
                  </svg>
                   {t("chat.recall")}
                </button>
              )}
            </div>
            {/* Only the rows scroll: a long queue must not push the input and its buttons off screen (#1428). */}
            <div style={{
              maxHeight: "min(180px, calc(var(--app-viewport-height, 100dvh) * 0.25))",
              overflowY: "auto",
              overscrollBehavior: "contain",
            }}>
              {queuedMessages?.steering.map((text, i) => (
                <QueuedMessageRow key={`steer-${i}`} kind="steer" text={text} />
              ))}
              {queuedMessages?.followUp.map((text, i) => (
                <QueuedMessageRow key={`followup-${i}`} kind="follow-up" text={text} />
              ))}
            </div>
          </div>
        )}
        {/* Retry banner */}
        {retryInfo && (
          <div style={{
            marginBottom: 8, padding: "5px 10px",
            background: "rgba(234,179,8,0.08)", border: "1px solid rgba(234,179,8,0.25)",
            borderRadius: 6, fontSize: 12, color: "rgba(180,130,0,0.9)",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
            </svg>
             {t("chat.retrying", { attempt: retryInfo.attempt, max: retryInfo.maxAttempts })}{retryInfo.errorMessage && <span style={{ opacity: 0.7, marginLeft: 4 }}>— {retryInfo.errorMessage}</span>}
          </div>
        )}
        {compactResultText && (
          <div style={{
            marginBottom: 8, padding: "5px 10px",
            background: "rgba(16,185,129,0.08)", border: "1px solid rgba(16,185,129,0.24)",
            borderRadius: 6, fontSize: 12, color: "rgba(5,150,105,0.95)",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <polyline points="20 6 9 17 4 12" />
            </svg>
            {compactResultText}
          </div>
        )}
        {compactError && (
          <div
            role="alert"
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 6,
              marginBottom: 8,
              padding: onDismissCompactError ? "3px 3px 3px 10px" : "7px 10px",
              background: "rgba(239,68,68,0.07)",
              border: "1px solid rgba(239,68,68,0.3)",
              borderRadius: 6,
              color: "var(--danger)",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              lineHeight: 1.5,
            }}
          >
            <span style={{ minWidth: 0, flex: 1, padding: onDismissCompactError ? "4px 0" : 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{compactError}</span>
            {onDismissCompactError && <DismissButton onClick={onDismissCompactError} title={t("chat.dismissCompactError")} />}
          </div>
        )}
        {/* Quoted sessions: chips beside the attachments, removed with the × */}
        {attachedReferences.length > 0 && (
          <div style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
            {attachedReferences.map((reference) => (
              <span
                key={reference.id}
                title={referenceTooltip(reference)}
                style={{
                  display: "flex", alignItems: "center", gap: 4,
                  maxWidth: 260, padding: "3px 4px 3px 7px",
                  border: "1px solid rgba(59,130,246,0.28)", borderRadius: 6,
                  background: "color-mix(in srgb, var(--accent) 8%, var(--bg-panel))",
                  color: "var(--text)", fontSize: 12,
                }}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--accent)" }} aria-hidden="true">
                  <path d="M8 8h8M8 12h8M8 16h5" /><rect x="4" y="4" width="16" height="16" rx="2" />
                </svg>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {referenceTitle(reference)}
                </span>
                <button
                  type="button"
                  onClick={() => removeSessionReference(reference.id)}
                  aria-label={t("chat.removeReference")}
                  title={t("chat.removeReference")}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: 16, height: 16, flexShrink: 0, padding: 0,
                    border: "none", borderRadius: 4, background: "none",
                    color: "var(--text-dim)", cursor: "pointer",
                  }}
                >
                  <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                    <line x1="1" y1="1" x2="7" y2="7" /><line x1="7" y1="1" x2="1" y2="7" />
                  </svg>
                </button>
              </span>
            ))}
          </div>
        )}
        {/* Image previews */}
        {attachedImages.length > 0 && (
          <div style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
            {attachedImages.map((img, i) => (
              <div key={i} style={{ position: "relative", flexShrink: 0 }}>
                <ImagePreview key={img.previewUrl} src={img.previewUrl}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={img.previewUrl}
                    alt=""
                    style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)", display: "block" }}
                  />
                </ImagePreview>
                <button
                  type="button"
                  onClick={() => removeImage(i)}
                  aria-label={t("chat.removeImage", { index: i + 1 })}
                  title={t("chat.removeImage", { index: i + 1 })}
                  style={{
                    position: "absolute", top: -4, right: -4,
                    width: isMobile ? 24 : 16, height: isMobile ? 24 : 16, borderRadius: "50%",
                    background: "var(--bg-panel)", border: "1px solid var(--border)",
                    display: "flex", alignItems: "center", justifyContent: "center",
                    cursor: "pointer", padding: 0, color: "var(--text-muted)",
                  }}
                >
                  <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                    <line x1="1" y1="1" x2="7" y2="7" /><line x1="7" y1="1" x2="1" y2="7" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Main input */}
        <div style={{ position: "relative", minWidth: 0 }}>
          {historyMenuOpen && !extensionUiOpen && inputHistory.length > 0 && (
            <div
              ref={historyMenuRef}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: "calc(100% + 8px)",
                zIndex: 120,
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
                overflow: "hidden",
                maxHeight: "min(44vh, 360px)",
              }}
            >
              <div
                title={t("chat.inputHistory")}
                style={{
                  height: 30,
                  padding: "0 10px",
                  borderBottom: "1px solid var(--border)",
                  display: "flex",
                  alignItems: "center",
                  color: "var(--text-dim)",
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 12a9 9 0 1 0 3-6.7" />
                  <path d="M3 4v5h5" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </div>
              <div style={{ maxHeight: "calc(min(44vh, 360px) - 31px)", overflowY: "auto", padding: 4 }}>
                {inputHistory.map((item, index) => {
                  const active = index === historyActiveIndex;
                  return (
                    <button
                      key={`${index}:${item}`}
                      ref={(node) => {
                        historyItemRefs.current[index] = node;
                      }}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (e.button !== 0) return;
                        applyHistoryInput(item);
                      }}
                      onMouseEnter={() => setHistoryActiveIndex(index)}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        padding: "7px 8px",
                        border: "none",
                        borderRadius: 6,
                        background: active ? "var(--bg-selected)" : "none",
                        color: "var(--text)",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: 12.5,
                        lineHeight: 1.45,
                      }}
                    >
                      <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-dim)", paddingTop: 1 }}>
                        {index + 1}
                      </span>
                      <span style={{ minWidth: 0, display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 2, overflow: "hidden", overflowWrap: "anywhere", unicodeBidi: "plaintext", textAlign: "start" }}>
                        {item}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {argumentCompletionVisible && !extensionUiOpen && (
            <div ref={argumentCompletionMenuRef} role="listbox" aria-label={t("chat.slashCommands", { label: slashCommandCountLabel })} style={{ ...paletteShellStyle(argumentCompletionMaxHeight === null ? "min(48vh, 360px)" : `min(48vh, 360px, ${argumentCompletionMaxHeight}px)`), zIndex: 121 }}>
              <div style={paletteHeaderStyle()}>
                <span>{t("chat.slashCommands", { label: argumentCompletions.length === 1 ? t("chat.match") : t("chat.matches", { count: argumentCompletions.length }) })}</span>
                <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
              </div>
              <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                {argumentCompletions.map((item, index) => (
                  <button key={`${item.value}:${index}`} ref={(node) => { argumentCompletionItemRefs.current[index] = node; }} type="button" role="option" aria-selected={index === argumentCompletionIndex}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      if (event.button !== 0) return;
                      applyArgumentCompletion(item);
                    }}
                    onMouseEnter={() => setArgumentCompletionIndex(index)}
                    style={paletteCardStyle(index === argumentCompletionIndex)}>
                    <span style={{ fontSize: 13, overflowWrap: "anywhere", wordBreak: "break-word" }}>{item.label}</span>
                    {item.description && <span style={{ color: "var(--text-dim)", fontSize: 11, lineHeight: 1.35 }}>{item.description}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}
          {slashMenuOpen && slashQuery !== null && !extensionUiOpen && (
            <div
              ref={slashMenuRef}
              style={paletteShellStyle(slashMenuMaxHeight === null
                ? "min(72.8vh, 598px)"
                : `min(72.8vh, 598px, ${slashMenuMaxHeight}px)`)}
            >
              <div style={paletteHeaderStyle()}>
                 <span>{slashCommandsLoading ? t("chat.loadingCommands") : t("chat.slashCommands", { label: slashCommandCountLabel })}</span>
                 <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
              </div>
              <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 10 }}>
                {!slashCommandsLoading && filteredSlashCommands.length === 0 ? (
                  <div style={{ padding: "2px 2px 4px", fontSize: 12, color: "var(--text-dim)" }}>
                     {t("chat.noCommands")}
                  </div>
                ) : (
                  groupedSlashCommands.map((group) => (
                    <section key={group.source} style={{ marginBottom: 12 }}>
                      <div
                        style={{
                          position: "sticky",
                          top: -10,
                          zIndex: 1,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "4px 0 6px",
                          background: "var(--bg)",
                          color: "var(--text-dim)",
                          fontSize: 10,
                          fontWeight: 600,
                          textTransform: "uppercase",
                        }}
                      >
                           <span>{t(SLASH_SOURCE_GROUP_LABEL_KEYS[group.source])}</span>
                        <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500 }}>{group.items.length}</span>
                      </div>
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                          gap: 8,
                        }}
                      >
                        {group.items.map(({ command, index }) => {
                          const active = index === slashActiveIndex;
                          const dormant = isDormantSkillCommand(command, skillDormancy);
                          const templatePath = onOpenFile && editableTemplatePath(command);
                          const openLabel = t("chat.openWrittenFile", { name: `${command.name}.md` });
                          const item = (
                            <button
                              key={`${command.source}:${command.name}`}
                              ref={(node) => {
                                slashItemRefs.current[index] = node;
                              }}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                if (e.button !== 0) return;
                                applySlashCommand(command);
                              }}
                              onMouseEnter={() => setSlashActiveIndex(index)}
                              style={{
                                width: "100%",
                                minWidth: 0,
                                minHeight: 58,
                                ...paletteCardStyle(active),
                                ...(templatePath ? { paddingRight: 40 } : {}),
                              }}
                            >
                              <span style={{
                                fontSize: 13,
                                fontFamily: "var(--font-mono)",
                                overflowWrap: "anywhere",
                                wordBreak: "break-word",
                                color: dormant ? "var(--text-dim)" : undefined,
                              }}>
                                /{command.name}
                                {command.source === "prompt" && command.argumentHint && (
                                  <span style={{ color: "var(--text-dim)" }}>{` ${command.argumentHint}`}</span>
                                )}
                                {dormant && (
                                  <span style={{
                                    marginLeft: 6,
                                    padding: "0 4px",
                                    border: "1px solid var(--border)",
                                    borderRadius: 3,
                                    fontSize: 9,
                                    color: "var(--text-dim)",
                                    whiteSpace: "nowrap",
                                  }}>
                                    {t("chat.dormant")}
                                  </span>
                                )}
                              </span>
                               {command.description && (
                                <span style={{
                                  display: "-webkit-box",
                                  WebkitBoxOrient: "vertical",
                                  WebkitLineClamp: 2,
                                  overflow: "hidden",
                                  fontSize: 11,
                                  lineHeight: 1.35,
                                  color: "var(--text-dim)",
                                }}>
                                   {getSlashDescription(command, t)}
                                </span>
                              )}
                            </button>
                          );
                          if (!templatePath) return item;
                          return (
                            <div key={`${command.source}:${command.name}`} style={{ position: "relative", display: "flex" }}>
                              {item}
                              <button
                                type="button"
                                className="open-file-key"
                                aria-label={openLabel}
                                title={templatePath}
                                // Pressing it neither takes the composer's focus nor picks the row.
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  closeSlashMenu();
                                  onOpenFile(templatePath);
                                }}
                              >
                                <SidePanelIcon size={14} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ))
                )}
              </div>
            </div>
          )}
          {atMenuOpen && atQuery !== null && !extensionUiOpen && (() => {
            // Provisional rows stand in while a listing loads; only a prefix
            // that names a new directory, or nothing at all, waits.
            const indexLoading = atPathQuery !== null
              ? pathListing.loading && !pathListing.failed && atMatches.length === 0
              : fileIndexLoading && (!fileIndex || fileIndex.cwd !== cwd);
             const matchCountLabel = atMatchCountCapped
               ? t("chat.manyMatches", { count: atMatchCount })
               : atMatchCount === 1 ? t("chat.match") : t("chat.matches", { count: atMatchCount });
            // With a truncated index, local results are provisional — the
            // debounced server search over the full listing replaces them.
            const truncatedHint = atPathQuery === null && fileIndex?.truncated && !serverResultInUse
               ? (atQuery.query ? t("chat.searchingAll") : t("chat.indexTruncated"))
              : "";
            return (
              <div
                ref={atMenuRef}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: "calc(100% + 8px)",
                  zIndex: 120,
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
                  overflow: "hidden",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  maxHeight: atMenuMaxHeight === null
                    ? "min(48vh, 400px)"
                    : `min(48vh, 400px, ${atMenuMaxHeight}px)`,
                }}
              >
                <div
                  style={{
                    padding: "8px 10px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                    color: "var(--text-dim)",
                    flexShrink: 0,
                  }}
                >
                  <span>
                    {indexLoading
                       ? t("chat.loadingFiles")
                       : t("chat.files", { label: matchCountLabel, hint: truncatedHint })}
                  </span>
                   <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
                </div>
                <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
                  {!indexLoading && atMatches.length === 0 ? (
                    <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--text-dim)" }}>
                       {needsServerSearch && !serverResultInUse ? t("chat.searching") : t("chat.noMatchingFiles")}
                    </div>
                  ) : (
                    atMatches.map((entry, index) => {
                      const active = index === atActiveIndex;
                      const name = entry.path.slice(lastPathSeparator(entry.path) + 1) || entry.path;
                      const dirPrefix = entry.path.slice(0, entry.path.length - name.length);
                      const fullPath = entry.isDir ? `${entry.path}/` : entry.path;
                      return (
                        <button
                          key={`${entry.isDir ? "d" : "f"}:${entry.path}`}
                          title={fullPath}
                          aria-label={fullPath}
                          ref={(node) => {
                            atItemRefs.current[index] = node;
                          }}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            if (e.button !== 0) return;
                            applyAtCompletion(entry);
                          }}
                          onMouseEnter={() => setAtActiveIndex(index)}
                          style={{
                            width: "100%",
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "6px 8px",
                            border: "none",
                            borderRadius: 6,
                            background: active ? "var(--bg-selected)" : "none",
                            color: "var(--text)",
                            cursor: "pointer",
                            textAlign: "left",
                            fontSize: 12.5,
                            fontFamily: "var(--font-mono)",
                          }}
                        >
                          <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
                            {entry.isDir ? <FolderIcon size={14} /> : getFileIcon(name, 14)}
                          </span>
                          <span dir="ltr" style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0, flex: 1, whiteSpace: "nowrap" }}>
                            <span style={{ display: "flex", minWidth: 0, flexShrink: 0, maxWidth: dirPrefix ? "70%" : "100%" }}>
                              <bdi style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{name}</bdi>
                              {entry.isDir && <span style={{ color: "var(--text-dim)" }}>/</span>}
                            </span>
                            {dirPrefix && (
                              <span dir="rtl" style={{ overflow: "hidden", textOverflow: "ellipsis", color: "var(--text-dim)", fontSize: 11.5 }}>
                                <bdi dir="ltr">{dirPrefix}</bdi>
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })()}
          {hashMenuOpen && hashQuery !== null && !extensionUiOpen && (() => {
            const loading = hashLoading && hashSessions === null;
            const matchCountLabel = hashMatches.length === 1 ? t("chat.match") : t("chat.matches", { count: hashMatches.length });
            return (
              <div
                ref={hashMenuRef}
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: "calc(100% + 8px)",
                  zIndex: 120,
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  boxShadow: "0 -6px 20px rgba(0,0,0,0.12)",
                  overflow: "hidden",
                  boxSizing: "border-box",
                  display: "flex",
                  flexDirection: "column",
                  maxHeight: hashMenuMaxHeight === null
                    ? "min(48vh, 400px)"
                    : `min(48vh, 400px, ${hashMenuMaxHeight}px)`,
                }}
              >
                <div
                  style={{
                    padding: "8px 10px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                    color: "var(--text-dim)",
                    flexShrink: 0,
                  }}
                >
                  <span>
                    {loading
                      ? t("chat.loadingSessions")
                      : t("chat.sessions", { label: matchCountLabel })}
                  </span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>{t("chat.tabEnter")}</span>
                </div>
                <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", padding: 4 }}>
                  {!loading && hashMatches.length === 0 ? (
                    <div style={{ padding: "6px 8px", fontSize: 12, color: "var(--text-dim)" }}>
                      {t("chat.noMatchingSessions")}
                    </div>
                  ) : (
                    hashMatches.map((session, index) => {
                      const active = index === hashActiveIndex;
                      const title = session.name || session.firstMessage || session.id;
                      const cwdBase = session.cwd.split(/[\\/]/).pop() || session.cwd;
                      return (
                        <button
                          key={session.id}
                          ref={(node) => {
                            hashItemRefs.current[index] = node;
                          }}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            if (e.button !== 0) return;
                            void applyHashCompletion(session);
                          }}
                          onMouseEnter={() => setHashActiveIndex(index)}
                          style={{
                            width: "100%",
                            display: "flex",
                            flexDirection: "column",
                            gap: 2,
                            padding: "6px 8px",
                            border: "none",
                            borderRadius: 6,
                            background: active ? "var(--bg-selected)" : "none",
                            color: "var(--text)",
                            cursor: "pointer",
                            textAlign: "left",
                            fontSize: 12.5,
                          }}
                        >
                          <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {title}
                          </span>
                          <span style={{
                            minWidth: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            fontSize: 11,
                            color: "var(--text-dim)",
                            fontFamily: "var(--font-mono)",
                          }}>
                            {cwdBase} · {formatShortRelativeTime(session.modified, locale)}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })()}
          <div
            className={stackedComposer ? undefined : "chat-composer-row"}
            style={{
              minWidth: 0,
              display: "flex",
              flexDirection: stackedComposer && !stopInRunRow ? "column" : "row",
              // The draft takes a whole line; Stop and the run's buttons wrap to the next.
              flexWrap: stopInRunRow ? "wrap" : undefined,
              gap: 8,
              alignItems: stackedComposer ? "stretch" : "center",
              background: "var(--bg)",
              border: compact ? "none" : `1px solid ${bashMode ? "var(--tool-bg)" : isStreaming && (onSteer || onFollowUp)
                ? "rgba(234,179,8,0.4)"
                : "color-mix(in srgb, var(--border) 70%, transparent)"}`,
              borderRadius: compact ? 0 : 14,
              padding: compact ? 0 : isMobile ? "6px 6px 6px 12px" : "10px 10px 10px 14px",
              boxShadow: compact ? "none" : "0 1px 2px rgba(15,23,42,0.04), 0 8px 24px -12px rgba(15,23,42,0.10)",
              transition: "border-color 0.15s, background 0.15s, box-shadow 0.15s",
            } as React.CSSProperties}
          >
          <textarea
            ref={textareaRef}
            className="chat-input-textarea"
            dir="auto"
            aria-label={compact ? t("chat.askInSideChat") : undefined}
            data-suggestion={shownSuggestion ? true : undefined}
            value={value}
            onChange={(e) => {
              valueRef.current = e.target.value;
              argumentCompletionSuppressedRef.current = null;
              invalidateArgumentCompletion();
              setValue(e.target.value);
              setHistoryMenuOpen(false);
              updateAtQuery(e.target.value, e.target.selectionStart);
              updateHashQuery(e.target.value, e.target.selectionStart);
            }}
            onSelect={(e) => {
              const el = e.currentTarget;
              invalidateArgumentCompletion();
              updateAtQuery(el.value, el.selectionStart);
              updateHashQuery(el.value, el.selectionStart);
            }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              isComposingRef.current = true;
              invalidateArgumentCompletion();
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false;
              argumentCompletionSuppressedRef.current = null;
              lastCompositionEndAtRef.current = Date.now();
              const el = e.currentTarget;
              setValue(el.value);
              invalidateArgumentCompletion();
              updateAtQuery(el.value, el.selectionStart);
              updateHashQuery(el.value, el.selectionStart);
            }}
            onInput={handleInput}
            onPaste={handlePaste}
            placeholder={
              isCompacting
                ? t("chat.compactingPlaceholder")
                : holdsMessages ? t("chat.waitingForAnswer")
                : isStreaming && (onSteer || onFollowUp)
                ? t("chat.steerPlaceholder")
                : isStreaming ? t("chat.agentPlaceholder")
                : shownSuggestion ?? t("chat.messagePlaceholder")
            }
            rows={1}
            style={{
              flex: stackedComposer ? "none" : 1,
              minWidth: 0,
              width: "100%",
              background: "none",
              border: "none",
              outline: "none",
              resize: "none",
              color: "var(--text)",
              fontSize: "var(--chat-content-font-size, 14px)",
              lineHeight: 1.6,
              fontFamily: "inherit",
              minHeight: compact ? 96 : 24,
              maxHeight: COMPOSER_MAX_HEIGHT,
              overflowX: "hidden",
              overflowY: "hidden",
            }}
          />

          {stopInRunRow && (
            // At the row's start: when the run ends the row goes and Send comes back at
            // its end, so a second tap on Stop cannot send the draft.
            <button
              type="button"
              onClick={onAbort}
              title={t("chat.stopAgent")}
              aria-label={t("chat.stop")}
              style={{
                flexShrink: 0,
                marginInlineEnd: "auto",
                width: 44,
                display: "grid", placeItems: "center",
                padding: 0,
                background: "rgba(239,68,68,0.08)",
                border: "1px solid rgba(239,68,68,0.3)",
                borderRadius: 8,
                color: "var(--danger)",
                cursor: "pointer",
              }}
            >
              <svg width="12" height="12" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <rect x="1.5" y="1.5" width="7" height="7" rx="1.5" fill="currentColor" />
              </svg>
            </button>
          )}
          {isStreaming && !bashMode ? (
            <div
              style={{
                display: "flex", alignItems: "stretch", gap: 6, alignSelf: "flex-end",
                ...(stopInRunRow ? { flex: "1 1 0", minWidth: 0, justifyContent: "flex-end" } : { flexShrink: 0 }),
              }}
            >
              {onSideChat && (
                <button
                  type="button"
                  onClick={sendToSideChat}
                  disabled={!canSendToSideChat}
                  title={t("chat.sideChatHint")}
                  aria-label={t("chat.sideChat")}
                  className={`bg-transparent ${canSendToSideChat ? "cursor-pointer text-text-muted hover:bg-bg-hover hover:text-text" : "cursor-not-allowed text-text-dim"}`}
                  style={{
                    flexShrink: 0,
                    width: 38,
                    display: "grid", placeItems: "center",
                    padding: 0,
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                  }}
                >
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a8 8 0 0 1-8 8H5.5a2 2 0 0 1-1.4-3.4A8 8 0 1 1 21 12z" /><path d="M13 8.5v7M9.5 12h7" />
                  </svg>
                </button>
              )}
              {onSteer && (
                <button
                  onClick={() => sendQueued("steer")}
                  disabled={!canQueueStreamingMessage}
                  title={holdsMessages ? t("chat.waitingForAnswer") : t("chat.steerHint")}
                  aria-label={t("chat.steer")}
                  style={{
                    display: "flex", alignItems: "center", gap: 5,
                    ...runButtonFit,
                    background: canQueueStreamingMessage ? "rgba(234,179,8,0.12)" : "none",
                    border: "1px solid rgba(234,179,8,0.35)",
                    borderRadius: 8,
                    color: canQueueStreamingMessage ? "rgba(180,130,0,1)" : "var(--text-dim)",
                    cursor: canQueueStreamingMessage ? "pointer" : "not-allowed",
                    fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em",
                  }}
                >
                  <svg width="12" height={runIconHeight} viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 1 L9 5 L5 9" /><line x1="1" y1="5" x2="9" y2="5" />
                  </svg>
                  <span className="chat-composer-run-label">{t("chat.steer")}</span>
                </button>
              )}
              {onFollowUp && (
                <button
                  onClick={() => sendQueued("followup")}
                  disabled={!canQueueStreamingMessage}
                  title={holdsMessages
                    ? t("chat.waitingForAnswer")
                    : `${t("chat.followUpHint")} (${enterSendMode === "ctrlEnter" ? "Ctrl/Cmd+" : ""}Alt/Option+Enter)`}
                  aria-label={t("chat.followUp")}
                  aria-keyshortcuts={enterSendMode === "ctrlEnter" ? "Control+Alt+Enter Meta+Alt+Enter" : "Alt+Enter"}
                  style={{
                    display: "flex", alignItems: "center", gap: 5,
                    ...runButtonFit,
                    background: canQueueStreamingMessage ? "rgba(129,140,248,0.12)" : "none",
                    border: "1px solid rgba(129,140,248,0.35)",
                    borderRadius: 8,
                    color: canQueueStreamingMessage ? "rgba(99,102,241,1)" : "var(--text-dim)",
                    cursor: canQueueStreamingMessage ? "pointer" : "not-allowed",
                    fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em",
                  }}
                >
                  <svg width="12" height={runIconHeight} viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="5" y1="1" x2="5" y2="6" /><polyline points="2.5 3.5 5 1 7.5 3.5" />
                    <line x1="2" y1="9" x2="8" y2="9" />
                  </svg>
                  <span className="chat-composer-run-label">{t("chat.followUp")}</span>
                </button>
              )}
            </div>
          ) : (
            <>
            {/* A phone's keyboard has no Tab. */}
            {isMobile && shownSuggestion && (
              <button
                type="button"
                onClick={acceptSuggestion}
                title={t("chat.useSuggestion")}
                aria-label={t("chat.useSuggestion")}
                style={{
                  flexShrink: 0,
                  alignSelf: "flex-end",
                  display: "grid", placeItems: "center",
                  width: 36, height: 36, padding: 0,
                  background: "var(--bg-panel)",
                  border: "none",
                  borderRadius: 8,
                  color: "var(--accent)",
                  cursor: "pointer",
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 12h13" /><path d="m11 6 6 6-6 6" /><path d="M21 5v14" />
                </svg>
              </button>
            )}
            <button
              onClick={handleSend}
              disabled={!canSend}
              title={t("chat.send")}
              aria-label={t("chat.send")}
              style={{
                flexShrink: 0,
                alignSelf: "flex-end",
                display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                // Mobile: icon-only so the placeholder and draft keep the width.
                ...(isMobile ? { width: 36, height: 36, padding: 0 } : { padding: "7px 14px" }),
                background: canSend ? "var(--accent)" : "var(--bg-panel)",
                border: "none",
                borderRadius: 8,
                color: canSend ? "var(--accent-contrast)" : "var(--text-dim)",
                cursor: canSend ? "pointer" : "not-allowed",
                fontSize: 13,
                fontWeight: 600,
                letterSpacing: "-0.01em",
                boxShadow: canSend ? "0 1px 3px color-mix(in srgb, var(--accent) 25%, transparent)" : "none",
                transition: "background 0.15s, box-shadow 0.15s",
              }}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="2" y1="7" x2="11" y2="7" />
                <polyline points="7.5 3 12 7 7.5 11" />
              </svg>
              {!isMobile && t("chat.send")}
            </button>
            </>
          )}
          </div>
        </div>

        {/* Bash mode status label */}
        {bashMode && (
          <div className="text-xs px-2 py-1" style={{ color: bashExcluded ? "var(--text-muted)" : "var(--accent)", marginTop: 4 }}>
             {t("chat.shell")} · {bashExcluded ? t("chat.outputLocal") : t("chat.outputModel")}
          </div>
        )}

        {/* Bottom bar: left | center (context) | right */}
        {!compact && <div className="chat-input-controls" style={{
          marginTop: isMobile ? 4 : 8,
          display: isMobile ? "grid" : "flex",
          gridTemplateColumns: isMobile ? "minmax(0, 1fr) auto" : undefined,
          alignItems: "center",
          gap: 6,
        }}>

          {/* LEFT: attach + model selector (idle) or steer/followup toggle (streaming) */}
          <div style={{ flex: isMobile ? "1 1 auto" : "0 0 auto", minWidth: 0, display: "flex", alignItems: "center", gap: 2 }}>
            <button
              onClick={() => fileInputRef.current?.click()}
             title={t("chat.attachFiles")}
              style={{
                flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                width: controlSize, height: controlSize, padding: 0,
                background: "none", border: "none",
                borderRadius: 9,
                color: attachedImages.length ? "var(--accent)" : "var(--text-muted)",
                cursor: "pointer",
                opacity: 1,
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "var(--bg-hover)";
                e.currentTarget.style.color = attachedImages.length ? "var(--accent)" : "var(--text)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "none";
                e.currentTarget.style.color = attachedImages.length ? "var(--accent)" : "var(--text-muted)";
              }}
            >
              <svg width={isMobile ? 18 : 15} height={isMobile ? 18 : 15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
            {/* Model selector - visible always, busy while a switch is pending; a switch during a run applies from its next request */}
            {(modelOptions.length > 0 || model || modelError) && onModelChange && (
              <ModelSelector
                options={modelOptions}
                value={model}
                onChange={onModelChange}
                onReselect={onModelChange}
                busy={modelSwitching}
                isAutoSelection={isAutoModelSelection}
                defaultValue={defaultModel}
                onSetDefault={onSetDefaultModel}
                allOptions={allModelList?.map((m) => ({ provider: m.provider, providerName: m.providerName, modelId: m.id, name: m.name, label: m.label }))}
                onShowAll={onLoadAllModels}
              />
            )}
          </div>

          {/* spacer */}
          {!isMobile && <div style={{ flex: 1 }} />}

          {/* RIGHT: thinking + tools preset + compact + sound (idle) | Stop + sound (streaming) */}
          <div ref={controlsMenuRef} style={{
            flex: "0 0 auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            position: "relative",
            marginLeft: isMobile ? 0 : "auto",
          }}>
            {isMobile && (
              <button
                type="button"
                 title={controlsMenuOpen ? undefined : t("chat.moreControls")}
                 aria-label={t("chat.moreControls")}
                aria-expanded={controlsMenuOpen}
                aria-hidden={controlsMenuOpen || undefined}
                tabIndex={controlsMenuOpen ? -1 : undefined}
                onClick={() => {
                  setControlsMenuOpen(true);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "100%",
                  height: controlSize,
                  padding: "8px 10px",
                  background: "none",
                  border: "none",
                  borderRadius: 9,
                  color: "var(--text-muted)",
                  cursor: controlsMenuOpen ? "default" : "pointer",
                  fontSize: 12,
                  fontWeight: 500,
                  visibility: controlsMenuOpen ? "hidden" : "visible",
                  pointerEvents: controlsMenuOpen ? "none" : "auto",
                }}
                onMouseEnter={(e) => {
                  if (controlsMenuOpen) return;
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = "var(--text)";
                }}
                onMouseLeave={(e) => {
                  if (controlsMenuOpen) return;
                  e.currentTarget.style.background = "none";
                  e.currentTarget.style.color = "var(--text-muted)";
                }}
              >
                {t("chat.moreControls")}
              </button>
            )}
            <div style={{
              display: isMobile ? (controlsMenuOpen ? "flex" : "none") : "flex",
              alignItems: "center",
              gap: isMobile ? 1 : 2,
              ...(isMobile ? {
                position: "absolute",
                right: 0,
                bottom: 0,
                zIndex: 60,
                padding: 1,
                width: "max-content",
                maxWidth: "calc(100vw - 32px)",
                flexWrap: "nowrap",
                justifyContent: "flex-end",
                border: "1px solid color-mix(in srgb, var(--border) 72%, transparent)",
                borderRadius: 10,
                background: "color-mix(in srgb, var(--bg-panel) 92%, var(--bg))",
                boxShadow: "0 8px 24px rgba(0,0,0,0.14)",
                backdropFilter: "blur(10px)",
              } : null),
            }}>
            {onThinkingLevelChange && (
              <div ref={thinkingDropdownRef} style={{ position: "relative" }}>
                <button
                  onClick={() => setThinkingDropdownOpen((v) => !v)}
                  title={isStreaming
                    ? t("chat.currentReasoning", { level: thinkingDisplayLabel })
                    : t("chat.changeReasoning", { level: thinkingDisplayLabel })}
                  aria-label={t("chat.changeReasoningLabel")}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
                    padding: isMobile ? "0 10px" : "8px 12px",
                    width: isMobile ? "auto" : undefined,
                    height: controlSize,
                    background: thinkingDropdownOpen ? "var(--bg-hover)" : "none",
                    border: "none",
                    borderRadius: 9,
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = "var(--bg-hover)";
                    e.currentTarget.style.color = "var(--text)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = thinkingDropdownOpen ? "var(--bg-hover)" : "none";
                    e.currentTarget.style.color = "var(--text-muted)";
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9.5 2A5.5 5.5 0 0 0 4 7.5c0 1.7.78 3.21 2 4.21V14a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1v-2.29c1.22-1 2-2.51 2-4.21A5.5 5.5 0 0 0 9.5 2z" />
                    <line x1="7" y1="18" x2="12" y2="18" />
                    <line x1="8" y1="21" x2="11" y2="21" />
                  </svg>
                  {(!isMobile || controlsMenuOpen) && <span style={{ whiteSpace: "nowrap" }}>{thinkingDisplayLabel}</span>}
                </button>
                {thinkingDropdownOpen && (
                  <div className="motion-open-up" style={{
                    position: "absolute", bottom: "calc(100% + 6px)",
                    ...(isMobile ? { left: 0 } : { right: 0 }),
                    zIndex: 100, background: "var(--bg)", border: "1px solid var(--border)",
                    borderRadius: 8, boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
                    overflow: "hidden", minWidth: 180,
                  }}>
                    {THINKING_LEVELS.filter((lvl) => {
                      if (!availableThinkingLevels) return true;
                      if (lvl === "auto") return true;
                      return availableThinkingLevels.includes(lvl);
                    }).map((lvl) => {
                      const isActive = lvl === "auto"
                        ? isAutoThinkingSelection
                        : !isAutoThinkingSelection && resolvedThinkingLevel === lvl;
                      const desc = t(THINKING_LEVEL_DESC_KEYS[lvl]);
                      const mappedVal = (lvl !== "auto" && thinkingLevelMap) ? thinkingLevelMap[lvl] : undefined;
                      const displayLabel = (mappedVal != null && mappedVal !== lvl) ? mappedVal : lvl;
                      const showOriginal = mappedVal != null && mappedVal !== lvl;
                      return (
                        <SelectorRow
                          key={lvl}
                          active={isActive}
                          onSelect={() => {
                            setThinkingDropdownOpen(false);
                            if (lvl === "auto") {
                              if (!isAutoThinkingSelection) onThinkingLevelChange("auto");
                              return;
                            }
                            if (!isActive || isAutoThinkingSelection) onThinkingLevelChange(lvl);
                          }}
                          gutter={Boolean(onSetDefaultThinkingLevel)}
                          star={onSetDefaultThinkingLevel && lvl !== "auto"
                            ? {
                                isDefault: savedDefaultThinkingLevel === lvl,
                                saveLabel: t("chat.saveDefaultThinking"),
                                defaultLabel: t("chat.defaultThinking"),
                                onSave: () => {
                                  setThinkingDropdownOpen(false);
                                  onSetDefaultThinkingLevel(lvl);
                                },
                              }
                            : undefined}
                        >
                          <span style={{ flex: 1 }}>
                            {displayLabel}
                            {showOriginal && <span style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--font-mono)", marginLeft: 5 }}>({lvl})</span>}
                          </span>
                          <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: 8 }}>{desc}</span>
                        </SelectorRow>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            {!isStreaming && onToolPresetChange && (
              <div ref={toolDropdownRef} style={{
                // On a phone the menu opens from the strip's right edge, not
                // the button's: its preset descriptions are wider than the room
                // right of the button, so it ran off the screen.
                position: isMobile ? "static" : "relative",
              }}>
                <button
                  onClick={(e) => { if (!isStreaming && !isStrayClick(e)) setToolDropdownOpen((v) => !v); }}
                  disabled={isStreaming}
                  title={t("chat.changeToolPreset") + `: ${toolPresetLabel}`}
                  aria-label={t("chat.changeToolPreset")}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
                    padding: isMobile ? "0 10px" : "8px 12px",
                    width: isMobile ? "auto" : undefined,
                    height: controlSize,
                    background: toolDropdownOpen ? "var(--bg-hover)" : "none",
                    border: "none",
                    borderRadius: 9,
                    color: "var(--text-muted)",
                    cursor: isStreaming ? "not-allowed" : "pointer",
                    fontSize: 12,
                    opacity: isStreaming ? 0.5 : 1,
                  }}
                  onMouseEnter={(e) => {
                    if (isStreaming) return;
                    e.currentTarget.style.background = "var(--bg-hover)";
                    e.currentTarget.style.color = "var(--text)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = toolDropdownOpen ? "var(--bg-hover)" : "none";
                    e.currentTarget.style.color = "var(--text-muted)";
                  }}
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
                  </svg>
                  {(!isMobile || controlsMenuOpen) && <span style={{ whiteSpace: "nowrap" }}>{toolPresetLabel}</span>}
                </button>
                {toolDropdownOpen && (
                  <div className="motion-open-up" style={{
                    position: "absolute",
                    bottom: "calc(100% + 6px)",
                    right: 0,
                    maxWidth: isMobile ? "calc(100vw - 16px)" : undefined,
                    zIndex: 100, background: "var(--bg)", border: "1px solid var(--border)",
                    borderRadius: 8, boxShadow: "0 -4px 16px rgba(0,0,0,0.10)",
                    overflow: "hidden", minWidth: 120,
                  }}>
                    {TOOL_PRESETS.map((lvl) => {
                      const preset = TOOL_PRESET_MAP[lvl];
                      const isActive = (toolPreset ?? "configured") === preset;
                      let desc: string;
                      if (lvl === "configured") desc = t("chat.configuredTools");
                      else if (lvl === "chat-only") desc = t("chat.chatOnly");
                      else if (lvl === "read-only") desc = t("chat.readOnlyTools", { count: 4 });
                      else if (lvl === "default") desc = t("chat.builtInTools", { count: 4 });
                      else desc = t("chat.allBuiltInTools");
                      return (
                        <button
                          key={lvl}
                          onClick={() => { setToolDropdownOpen(false); if (!isActive) onToolPresetChange(preset); }}
                          style={{
                            display: "flex", alignItems: "center", gap: 8,
                            width: "100%", padding: "7px 12px",
                            background: isActive ? "var(--bg-selected)" : "none",
                            border: "none",
                            color: isActive ? "var(--text)" : "var(--text-muted)",
                            cursor: "pointer", fontSize: 12, textAlign: "left",
                            fontWeight: isActive ? 600 : 400,
                            whiteSpace: "nowrap",
                          }}
                          onMouseEnter={(e) => { if (!isActive) e.currentTarget.style.background = "var(--bg-hover)"; }}
                          onMouseLeave={(e) => { if (!isActive) e.currentTarget.style.background = "none"; }}
                        >
                          {isActive
                            ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><polyline points="1.5 5 4 7.5 8.5 2.5" /></svg>
                            : <span style={{ width: 10, flexShrink: 0 }} />}
                          <span style={{ flex: 1 }}>{lvl}</span>
                          <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: 8 }}>{desc}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {(!isStreaming || isCompacting) && onCompact && (
              <div>
                <button
                  onClick={isCompacting ? onAbortCompaction : (e) => { if (!isStrayClick(e)) onCompact(); }}
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
                    padding: isMobile ? "0 10px" : "8px 12px",
                    width: isMobile ? "auto" : undefined,
                    height: controlSize,
                    background: isCompacting ? "rgba(239,68,68,0.08)" : "none",
                    border: "none",
                    borderRadius: 9,
                    color: isCompacting ? "var(--danger)" : "var(--text-muted)",
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = isCompacting ? "rgba(239,68,68,0.16)" : "var(--bg-hover)";
                    e.currentTarget.style.color = isCompacting ? "var(--danger)" : "var(--text)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = isCompacting ? "rgba(239,68,68,0.08)" : "none";
                    e.currentTarget.style.color = isCompacting ? "var(--danger)" : "var(--text-muted)";
                  }}
                   title={isCompacting ? t("chat.stopCompaction") : t("chat.compactContext")}
                   aria-label={isCompacting ? t("chat.stopCompaction") : t("chat.compactContext")}
                >
                  {isCompacting ? (
                    <><svg width="10" height="10" viewBox="0 0 10 10" fill="none"><rect x="2" y="2" width="6" height="6" rx="1" fill="currentColor" /></svg>{(!isMobile || controlsMenuOpen) && <span style={{ whiteSpace: "nowrap" }}>{t("chat.compacting")}</span>}</>
                  ) : (
                    <><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="4 14 10 14 10 20" /><polyline points="20 10 14 10 14 4" />
                      <line x1="10" y1="14" x2="3" y2="21" /><line x1="21" y1="3" x2="14" y2="10" />
                    </svg>{(!isMobile || controlsMenuOpen) && <span style={{ whiteSpace: "nowrap" }}>{t("chat.compact")}</span>}</>
                  )}
                </button>
              </div>
            )}

            {isStreaming && !stopInRunRow && (
              <button
                onClick={onAbort}
                 title={t("chat.stopAgent")}
                style={{
                  display: "flex", alignItems: "center", gap: 6,
                  padding: "8px 14px",
                  height: controlSize,
                  background: "rgba(239,68,68,0.08)",
                  border: "1px solid rgba(239,68,68,0.3)",
                  borderRadius: 9,
                  color: "var(--danger)",
                  cursor: "pointer",
                  fontSize: 12, fontWeight: 600,
                  whiteSpace: "nowrap", letterSpacing: "-0.01em",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.16)"; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(239,68,68,0.08)"; }}
              >
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <rect x="1.5" y="1.5" width="7" height="7" rx="1.5" fill="currentColor" />
                </svg>
                 {t("chat.stop")}
              </button>
            )}

            {onSoundToggle !== undefined && (
              <button
                onClick={onSoundToggle}
                 title={soundEnabled ? t("chat.disableSound") : t("chat.enableSound")}
                 aria-label={soundEnabled ? t("chat.disableSound") : t("chat.enableSound")}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "center", gap: 5,
                  width: controlSize,
                  height: controlSize,
                  padding: 0,
                  background: "none",
                  border: "none",
                  borderRadius: 9,
                  color: soundEnabled ? "var(--text-muted)" : "var(--text-dim)",
                  cursor: "pointer",
                  opacity: soundEnabled ? 1 : 0.55,
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.color = "var(--text)";
                  e.currentTarget.style.opacity = "1";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "none";
                  e.currentTarget.style.color = soundEnabled ? "var(--text-muted)" : "var(--text-dim)";
                  e.currentTarget.style.opacity = soundEnabled ? "1" : "0.55";
                }}
              >
                {soundEnabled ? (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                ) : (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                )}
              </button>
            )}
            {isMobile && controlsMenuOpen && (
              <button
                type="button"
                 title={t("chat.collapseControls")}
                 aria-label={t("chat.collapseControls")}
                aria-expanded={true}
                onClick={() => {
                  setToolDropdownOpen(false);
                  setThinkingDropdownOpen(false);
                  setControlsMenuOpen(false);
                }}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: isMobile ? controlSize : 36,
                  height: controlSize,
                  padding: 0,
                  marginLeft: 0,
                  background: "var(--bg-hover)",
                  border: "none",
                  borderLeft: "1px solid color-mix(in srgb, var(--border) 72%, transparent)",
                  borderRadius: "0 9px 9px 0",
                  color: "var(--text)",
                  cursor: "pointer",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--bg-selected)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
            </div>
          </div>

        </div>}
      </div>
    </fieldset>
  );
}));
