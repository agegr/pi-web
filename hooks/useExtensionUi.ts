import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import { stripAnsi } from "@/lib/ansi";
import { isBlockingExtensionUiRequest } from "@/lib/browser-notifications";
import { createCustomUiInputQueue, type CustomUiInput } from "@/lib/custom-ui-input";
import {
  enqueueExtensionUiRequest,
  isPanelWebCardRequest,
  removeExtensionUiRequest,
  retainExtensionUiRequests,
  upsertExtensionUiRequest,
} from "@/lib/extension-ui-queue";
import { updateExtensionWidgets } from "@/lib/extension-widgets";
import type { NoticeType } from "@/lib/notice-queue";
import { createShownNotices } from "@/lib/startup-issues";
import type {
  BlockingExtensionUiRequest,
  ExtensionStatusItem,
  ExtensionUiRequest,
  ExtensionWidgetItem,
  WebCardWait,
} from "@/lib/types";

// What a session's extensions show in the page through `ctx.ui`: dialogs and
// custom UIs waiting on the person (a custom UI's web card answering in place,
// ADR 0008), statuses and widgets around the composer, notices, the title and
// the composer's text. The session hook feeds it the stream's requests and the
// states it reads, and answers a dialog itself (respondToExtensionUi).

export type ExtensionUiDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;
export type ExtensionUiCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;

/**
 * The statuses, widgets and custom footer and header a session state carries; an absent field
 * leaves what is shown. A footer or header is its component's lines, `null` without one.
 */
export interface ExtensionDisplayState {
  extensionStatuses?: ExtensionStatusItem[] | null;
  extensionWidgets?: ExtensionWidgetItem[] | null;
  extensionFooter?: string[] | null;
  extensionHeader?: string[] | null;
}

/** A footer's or header's lines as received: anything but a list of strings is no component. */
function frameLines(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((line) => typeof line === "string") ? value : null;
}

function updateExtensionStatuses(
  items: ExtensionStatusItem[],
  key: string,
  text: string | undefined,
): ExtensionStatusItem[] {
  const rest = items.filter((item) => item.key !== key);
  return text !== undefined ? [...rest, { key, text }] : rest;
}

const isFirstNoticeShowing = createShownNotices();

export interface UseExtensionUiOptions {
  /** The session the page's answers go to. */
  sessionIdRef: RefObject<string | null>;
  addNotice: (notice: { id?: string; message: string; type?: NoticeType }) => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  chatInputRef?: RefObject<{ setText(text: string): void } | null>;
}

export function useExtensionUi({ sessionIdRef, addNotice, onAttentionNeeded, chatInputRef }: UseExtensionUiOptions) {
  const [extensionDialogs, setExtensionDialogs] = useState<ExtensionUiDialogRequest[]>([]);
  const [extensionCustomUis, setExtensionCustomUis] = useState<ExtensionUiCustomRequest[]>([]);
  // Claimed custom requests whose web card gave up (ADR 0008): the extension's panel shows them.
  const [webCardFallbacks, setWebCardFallbacks] = useState<ReadonlySet<string>>(() => new Set());
  // Bumped when the event stream (re)connects: the session's runtime, and so its cards, may be new.
  const [webCardsRevision, setWebCardsRevision] = useState(0);
  const [extensionStatuses, setExtensionStatuses] = useState<ExtensionStatusItem[]>([]);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);
  const [extensionFooter, setExtensionFooter] = useState<string[] | null>(null);
  const [extensionHeader, setExtensionHeader] = useState<string[] | null>(null);
  // Live `setStatus` / `setWidget` requests received while a `connected` status read is out:
  // replayed over that read so an update emitted after the server snapshotted `get_state` is
  // neither lost nor keeps the runtime's other statuses and widgets from showing.
  const connectDisplaySeqRef = useRef(0);
  const connectedDisplayUpdatesRef = useRef<{
    seq: number;
    statuses: Array<{ key: string; text: string | undefined }>;
    widgets: Array<{ key: string; lines: string[] | undefined; placement: "aboveEditor" | "belowEditor" | undefined }>;
  } | null>(null);

  const handleExtensionUiRequest = useCallback((request: ExtensionUiRequest) => {
    if (isBlockingExtensionUiRequest(request)) onAttentionNeeded?.(request);

    switch (request.method) {
      case "select":
      case "confirm":
      case "input":
      case "editor":
        setExtensionDialogs((queue) => enqueueExtensionUiRequest(queue, request));
        break;
      case "notify": {
        if (request.id && !isFirstNoticeShowing(request.id)) break;
        addNotice({
          id: request.id,
          message: stripAnsi(request.message),
          type: request.notifyType ?? "info",
        });
        break;
      }
      case "setStatus":
        if (connectedDisplayUpdatesRef.current?.seq === connectDisplaySeqRef.current) {
          connectedDisplayUpdatesRef.current.statuses.push({ key: request.statusKey, text: request.statusText });
        }
        setExtensionStatuses((prev) => updateExtensionStatuses(prev, request.statusKey, request.statusText));
        break;
      case "setWidget":
        if (connectedDisplayUpdatesRef.current?.seq === connectDisplaySeqRef.current) {
          connectedDisplayUpdatesRef.current.widgets.push({
            key: request.widgetKey,
            lines: request.widgetLines,
            placement: request.widgetPlacement,
          });
        }
        setExtensionWidgets((prev) => updateExtensionWidgets(
          prev,
          request.widgetKey,
          request.widgetLines,
          request.widgetPlacement,
        ));
        break;
      case "set_editor_text":
        // pi's editor setText(): the draft is replaced (an empty text clears it).
        chatInputRef?.current?.setText(stripAnsi(request.text));
        break;
      case "custom":
        setExtensionCustomUis((queue) => request.closed
          ? removeExtensionUiRequest(queue, request.id)
          : upsertExtensionUiRequest(queue, request));
        break;
    }
  }, [addNotice, onAttentionNeeded, chatInputRef]);

  /** A dialog answered here, or closed by its extension (`extension_ui_closed`). */
  const removeExtensionDialog = useCallback((id: string) => {
    setExtensionDialogs((queue) => removeExtensionUiRequest(queue, id));
  }, []);

  // The columns this page's footer last reported. A new runtime (an idle shutdown, a server
  // restart) draws its footer at 92 again, and the footer bar, still mounted, has no new size to
  // report: the stream's `connected` sends them again.
  const footerColumnsRef = useRef<number | null>(null);
  const sendFooterColumns = useCallback(async (columns: number) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "extension_footer_resize", columns });
    } catch (e) {
      console.error("Failed to send extension footer size:", e);
    }
  }, [sessionIdRef]);

  /** The event stream (re)connected; `pendingIds` are the requests the server still holds. */
  const extensionUiConnected = useCallback((pendingIds: readonly string[] | undefined) => {
    connectDisplaySeqRef.current += 1;
    connectedDisplayUpdatesRef.current = null;
    setWebCardsRevision((revision) => revision + 1);
    if (footerColumnsRef.current !== null) void sendFooterColumns(footerColumnsRef.current);
    if (pendingIds) {
      // The server replays what it still holds right after this event.
      const pending = new Set(pendingIds);
      setExtensionDialogs((queue) => retainExtensionUiRequests(queue, pending));
      setExtensionCustomUis((queue) => retainExtensionUiRequests(queue, pending));
    }
  }, [sendFooterColumns]);

  /** The session's runtime was replaced: its requests will never close here. */
  const dropExtensionUiRequests = useCallback(() => {
    connectDisplaySeqRef.current += 1;
    connectedDisplayUpdatesRef.current = null;
    setExtensionDialogs([]);
    setExtensionCustomUis([]);
    setWebCardFallbacks(new Set());
  }, []);

  /** Shows the statuses, widgets, footer and header a session state carries (`[]` and `null` clear them). */
  const applyExtensionDisplays = useCallback((state: ExtensionDisplayState | null | undefined) => {
    if (state?.extensionStatuses !== undefined) setExtensionStatuses(state.extensionStatuses ?? []);
    if (state?.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
    if (state?.extensionFooter !== undefined) setExtensionFooter(frameLines(state.extensionFooter));
    if (state?.extensionHeader !== undefined) setExtensionHeader(frameLines(state.extensionHeader));
  }, []);

  const beginConnectedExtensionDisplays = useCallback(() => {
    const seq = ++connectDisplaySeqRef.current;
    connectedDisplayUpdatesRef.current = { seq, statuses: [], widgets: [] };
    return seq;
  }, []);

  const endConnectedExtensionDisplays = useCallback((seq: number) => {
    if (connectedDisplayUpdatesRef.current?.seq === seq) connectedDisplayUpdatesRef.current = null;
  }, []);

  /**
   * Shows the statuses and widgets a `connected` status read carries, keeping any live
   * `setStatus` or `setWidget` that arrived while it was out. Footer and header come on the
   * stream (`extensionFrameEvents()`) ahead of `extension_footer_resize`.
   */
  const syncConnectedExtensionDisplays = useCallback((
    state: Pick<ExtensionDisplayState, "extensionStatuses" | "extensionWidgets"> | null | undefined,
    seq: number,
  ) => {
    if (seq !== connectDisplaySeqRef.current) return;
    const updates = connectedDisplayUpdatesRef.current?.seq === seq
      ? connectedDisplayUpdatesRef.current
      : null;
    connectedDisplayUpdatesRef.current = null;
    if (state?.extensionStatuses !== undefined) {
      let statuses = state.extensionStatuses ?? [];
      for (const update of updates?.statuses ?? []) {
        statuses = updateExtensionStatuses(statuses, update.key, update.text);
      }
      setExtensionStatuses(statuses);
    }
    if (state?.extensionWidgets !== undefined) {
      let widgets = state.extensionWidgets ?? [];
      for (const update of updates?.widgets ?? []) {
        widgets = updateExtensionWidgets(widgets, update.key, update.lines, update.placement);
      }
      setExtensionWidgets(widgets);
    }
  }, []);

  const [queueCustomUiInput] = useState(createCustomUiInputQueue);
  const sendCustomUiInput = useCallback((input: CustomUiInput) => {
    const sid = sessionIdRef.current;
    if (sid) queueCustomUiInput(sid, input);
  }, [sessionIdRef, queueCustomUiInput]);

  const sendExtensionCustomInput = useCallback((request: ExtensionUiCustomRequest, data: string) => {
    sendCustomUiInput({ type: "extension_ui_input", id: request.id, data });
  }, [sendCustomUiInput]);

  // The panel's width in terminal cells, and its height for a fullscreen one: the component
  // renders again to fit them.
  const resizeExtensionCustomUi = useCallback(async (requestId: string, columns: number, rows?: number) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_resize",
        id: requestId,
        columns,
        ...(rows === undefined ? {} : { rows }),
      });
    } catch (e) {
      console.error("Failed to send extension custom UI size:", e);
    }
  }, [sessionIdRef]);

  // The custom footer's width in terminal cells: the footer renders again to fit it.
  const resizeExtensionFooter = useCallback(async (columns: number) => {
    footerColumnsRef.current = columns;
    await sendFooterColumns(columns);
  }, [sendFooterColumns]);

  // A web card's `done(value)` or `cancel()` (ADR 0008): the server settles the claimed request.
  const answerWebCard = useCallback((requestId: string, value: unknown) => {
    sendCustomUiInput({ type: "custom_ui_result", id: requestId, value });
  }, [sendCustomUiInput]);

  // A command card's `send(message)`: the server hands it to the extension's `onMessage`.
  const messageWebCard = useCallback((requestId: string, message: unknown) => {
    sendCustomUiInput({ type: "custom_ui_message", id: requestId, message });
  }, [sendCustomUiInput]);

  const fallBackWebCard = useCallback((requestId: string) => {
    setWebCardFallbacks((previous) => previous.has(requestId) ? previous : new Set(previous).add(requestId));
  }, []);

  // The head of each queue is on screen; the rest wait behind it.
  const extensionDialog = extensionDialogs[0] ?? null;
  const waitingExtensionDialogCount = Math.max(0, extensionDialogs.length - 1);
  // A request a tool call's web card answers stays off the panel queue unless its card gave
  // up. A command's card takes the panel's place, or a right-panel tab.
  const panelCustomUis = useMemo(
    () => extensionCustomUis.filter((request) => !request.webCard || !("toolCallId" in request.webCard) || webCardFallbacks.has(request.id)),
    [extensionCustomUis, webCardFallbacks],
  );
  const webCardWaits = useMemo(() => {
    const waits = new Map<string, WebCardWait>();
    for (const request of extensionCustomUis) {
      if (request.webCard && "toolCallId" in request.webCard && !webCardFallbacks.has(request.id)) {
        const { toolCallId, nestedTool } = request.webCard;
        waits.set(toolCallId, { requestId: request.id, ...(nestedTool ? { nestedTool } : {}) });
      }
    }
    return waits;
  }, [extensionCustomUis, webCardFallbacks]);
  // A long-lived one, a command's card placed in the panel (a game the agent plays in turn),
  // opens in a right-panel tab beside the chat; the others wait on the person in the
  // extension panel.
  const waitingCustomUis = useMemo(() => panelCustomUis.filter((request) => !isPanelWebCardRequest(request)), [panelCustomUis]);
  const longLivedCustomUis = useMemo(() => panelCustomUis.filter(isPanelWebCardRequest), [panelCustomUis]);

  return {
    /** Dialogs and custom UIs open in the page: while any is, the session's stream stays. */
    openExtensionUiCount: extensionDialogs.length + extensionCustomUis.length,
    /** Something was asked: a dialog, or the panel or web card a run opened and waits for. */
    awaitsAnswer: extensionDialogs.length > 0 || extensionCustomUis.some((request) => !request.besideRun),
    extensionDialog,
    waitingExtensionDialogCount,
    waitingCustomUis,
    longLivedCustomUis,
    extensionStatuses,
    extensionWidgets,
    extensionFooter,
    extensionHeader,
    webCardWaits,
    webCardFallbacks,
    webCardsRevision,
    handleExtensionUiRequest,
    removeExtensionDialog,
    extensionUiConnected,
    dropExtensionUiRequests,
    applyExtensionDisplays,
    beginConnectedExtensionDisplays,
    endConnectedExtensionDisplays,
    syncConnectedExtensionDisplays,
    sendExtensionCustomInput,
    resizeExtensionCustomUi,
    resizeExtensionFooter,
    answerWebCard,
    messageWebCard,
    fallBackWebCard,
  };
}
