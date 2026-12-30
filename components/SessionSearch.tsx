"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatRelativeTime } from "@/lib/i18n/format";
import { projectNameOf } from "@/lib/session-tree";
import { sideChatHit } from "@/lib/session-search-hit";
import type { Translate } from "@/lib/i18n/types";
import type { SessionInfo } from "@/lib/types";
import { workspaceKeyOf } from "@/lib/workspace-memory";
import type { SessionSearchResponse } from "@/lib/session-search";

/** The results' count: "1 matching conversation", "3 matching conversations". */
export function sessionSearchCount(t: Translate, count: number): string {
  return t(count === 1 ? "sidebar.sessionSearchCountOne" : "sidebar.sessionSearchCount", { count });
}

export function SessionSearch({ open, query, onQueryChange, children, selectedSessionId, onSelectSession, onSelectSideChat, sessions, archivedSessionIds, projectNames }: {
  open: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  children: ReactNode;
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, entryId?: string, blockIndex?: number) => void;
  /** Picking a side chat's hit: its parent's chat opens, then the side chat's tab. */
  onSelectSideChat: (session: SessionInfo) => void;
  /** Every listed session: a side chat's hit names the parent it belongs to. */
  sessions: readonly SessionInfo[];
  /** Ids of every session in an archived family: their results are tagged, not hidden. */
  archivedSessionIds?: ReadonlySet<string>;
  /** The sidebar's project display names, by project key: a hit names its project like the tree's groups do. */
  projectNames?: Readonly<Record<string, string>>;
}) {
  const { t, locale } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ query: string; response?: SessionSearchResponse; failed?: boolean }>({ query: "" });
  const search = query.trim();
  const response = state.query === search ? state.response : undefined;
  const failed = state.query === search && state.failed;

  const projectLabelOf = (session: SessionInfo) => {
    const key = workspaceKeyOf(session);
    const root = session.projectRoot ?? session.cwd;
    return projectNames && Object.hasOwn(projectNames, key) ? projectNames[key] : projectNameOf(root);
  };

  // Re-runs only when the query changes. It deliberately does not depend on the
  // session-list version: ordinary agent activity bumps that version every few
  // seconds, which used to refetch (and re-order) results while they were being
  // read.
  useEffect(() => {
    if (!open || !search) return;
    const controller = new AbortController();
    setState({ query: search });
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/sessions/search?${new URLSearchParams({ q: search })}`, { signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as SessionSearchResponse;
        if (!controller.signal.aborted) setState({ query: search, response: data });
      } catch {
        if (!controller.signal.aborted) setState({ query: search, failed: true });
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, search]);

  // Use real button focus: Enter, Space, Tab and side-chat selection keep
  // their native/click paths. Never move focus when a response arrives.
  function navigate(event: KeyboardEvent<HTMLInputElement | HTMLButtonElement>, index: number) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented
      || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      // With nothing to clear, Escape still closes the phone's drawer.
      if (index < 0 && !query) return;
      event.preventDefault();
      if (index < 0) onQueryChange("");
      else input.current?.focus();
      return;
    }
    const count = response?.results.length ?? 0;
    if (!count) return;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = Math.min(index + 1, count - 1); break;
      case "ArrowUp": next = index < 0 ? count - 1 : index - 1; break;
      case "Home":
      case "End":
        if (index < 0) return; // Move the caret in the search field.
        next = event.key === "Home" ? 0 : count - 1;
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next < 0) {
      input.current?.focus();
      return;
    }
    const row = results.current?.querySelector<HTMLButtonElement>(`[data-search-hit="${next}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  }

  const field = open && (
    <div className="sidebar-search">
      <input
        ref={input}
        id="session-search-input"
        type="search"
        dir="auto"
        autoFocus
        value={query}
        maxLength={200}
        aria-label={t("sidebar.searchSessions")}
        aria-controls={search ? "session-search-results" : undefined}
        placeholder={t("sidebar.searchSessions")}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => navigate(event, -1)}
        className="sidebar-search-input"
      />
    </div>
  );

  if (!open || !search) return <>{field}{children}</>;
  return <>{field}
    <div ref={results} id="session-search-results" className="min-h-20 flex-1 overflow-y-auto" aria-busy={!response && !failed}>
      <div role="status" className="px-3 py-2 text-xs text-text-muted">
        {failed ? t("sidebar.sessionSearchFailed") : !response ? t("sidebar.sessionSearching")
          : response.results.length === 0 ? t("sidebar.sessionSearchEmpty")
          : sessionSearchCount(t, response.results.length)}
      </div>
      {response?.truncated && (
        <div role="status" className="px-3 pb-2 text-xs text-text-muted">{t("sidebar.sessionSearchPartial")}</div>
      )}
      {response?.results.map(({ session, entryId, blockIndex, titleMatch, before, match, after }, index) => {
        const side = session.relation?.kind === "side" ? session.relation : null;
        // A side chat's own title: its first message is the parent's question.
        const sideHit = side ? sideChatHit(session, sessions, t("agentSwitcher.sideChat")) : null;
        const title = sideHit ? sideHit.label : session.name || session.firstMessage;
        return (
          <button
            key={session.id}
            type="button"
            data-search-hit={index}
            onKeyDown={(event) => navigate(event, index)}
            onClick={() => {
              // A side chat is never picked as the main chat (ADR 0007). One an
              // Agents row already put there is a hit like any other: a tab of
              // the session on screen would only be closed again.
              if (side && session.id !== selectedSessionId) { onSelectSideChat(session); return; }
              onSelectSession(session, entryId, blockIndex);
            }}
            aria-current={session.id === selectedSessionId ? "true" : undefined}
            className={`block w-full cursor-pointer border-b border-border px-3 py-2 text-start hover:bg-bg-hover focus-visible:bg-bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${session.id === selectedSessionId ? "bg-bg-selected" : ""}`}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 truncate text-xs font-medium text-text" dir="auto">
                {titleMatch ? <>{before}<mark className="rounded-sm bg-accent/20 text-text">{match}</mark>{after}</> : title}
              </span>
              {archivedSessionIds?.has(session.id) && (
                <span className="shrink-0 rounded-[4px] border border-border px-1 text-[10px] leading-[14px] text-text-dim">{t("sidebar.archived")}</span>
              )}
            </span>
            {sideHit && (
              <span className="mt-1 block truncate text-[10px] text-text-dim" dir="auto" title={sideHit.parentTitle}>
                {sideHit.parentTitle ? t("sidebar.sideChatOf", { name: sideHit.parentTitle }) : t("agentSwitcher.sideChat")}
              </span>
            )}
            <span className="mt-1 flex min-w-0 gap-2 text-[10px] text-text-dim">
              <span className="min-w-0 flex-1 truncate" dir="auto" title={session.cwd}>
                <span className="font-medium text-text-muted">{projectLabelOf(session)}</span>
                {session.cwd !== (session.projectRoot ?? session.cwd) && ` · ${session.cwd}`}
              </span>
              <span className="shrink-0">{formatRelativeTime(session.modified, locale)}</span>
            </span>
            {!titleMatch && (
              <span className="mt-1 block text-xs leading-relaxed wrap-anywhere text-text-muted [unicode-bidi:plaintext] text-start">
                {before}<mark className="rounded-sm bg-accent/20 text-text">{match}</mark>{after}
              </span>
            )}
          </button>
        );
      })}
    </div>
  </>;
}
