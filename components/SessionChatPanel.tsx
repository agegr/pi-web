"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { ChatWindow } from "./ChatWindow";
import type { ChatInputHandle } from "./ChatInput";
import { useI18n } from "@/hooks/useI18n";
import { sessionForTab, sessionViewReadUrl } from "@/lib/session-view-prefetch";
import type { SessionInfo } from "@/lib/types";

type ChatProps = ComponentProps<typeof ChatWindow>;

interface Props extends Pick<ChatProps, "modelsRefreshKey" | "onOpenFile" | "onOpenSubagent" | "onToolEnd" | "onFilesUploaded" | "initialPrompt" | "onInitialPromptConsumed" | "soundEnabled" | "onSoundToggle" | "playDoneSound" | "unlockAudio" | "holdAudio" | "quoteSelectionEnabled" | "onSessionForked" | "onSessionEnded" | "onOpenSettings"> {
  sessionId: string;
  subagentSessions?: readonly SessionInfo[];
  running: boolean;
}

const RETRY_MS = 1000;

/**
 * A subagent's or side chat's right-panel tab: the chat, scoped to that
 * session. It is never the page's main chat: no URL, no sidebar row, and the
 * page's global shortcuts stay with the main chat. A listed subagent can open
 * directly. A tab opened by id alone still retries while its file is missing.
 */
export function SessionChatPanel({ sessionId, subagentSessions, running, ...chatProps }: Props) {
  const { t } = useI18n();
  const [info, setInfo] = useState<SessionInfo | null>(() => subagentSessions ? sessionForTab(sessionId, subagentSessions) : null);
  const readInfo = !subagentSessions || !info;
  const [state, setState] = useState<"loading" | "missing" | "error">("loading");
  // Edit from here, dropped files and a failed send's text all reach the composer through this.
  const chatInputRef = useRef<ChatInputHandle | null>(null);

  useEffect(() => {
    if (!readInfo) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        // Only `info` is read here: one message and the light tree, not the history, thinking and images the chat then reads itself.
        const res = await fetch(sessionViewReadUrl(sessionId, false, 1), { signal: controller.signal, cache: "no-store" });
        if (res.status === 404) {
          setState("missing");
          if (running) retry = setTimeout(() => void load(), RETRY_MS);
          return;
        }
        const data = await res.json() as { info?: SessionInfo };
        if (data.info) setInfo(data.info);
        else setState("error");
      } catch (error) {
        if (!(error instanceof Error && error.name === "AbortError")) setState("error");
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [sessionId, running, readInfo]);

  if (info) {
    return <ChatWindow {...chatProps} session={info} sessionRunning={running} newSessionCwd={null} newSessionDraftKey={null} chatInputRef={chatInputRef} panel />;
  }
  // If dispatch beat the file, keep the same loading state through the retry and the chat's read.
  if (subagentSessions && (state === "loading" || running)) {
    return <div className="flex h-full items-center justify-center text-text-muted">{t("chat.loadingSession")}</div>;
  }
  return (
    <div role={state === "error" ? "alert" : undefined} style={{ padding: "24px 16px", color: "var(--text-dim)", fontSize: 12, textAlign: "center" }}>
      {t(state === "loading" || running ? "sessionPanel.loading" : state === "missing" ? "sessionPanel.missing" : "sessionPanel.error")}
    </div>
  );
}
