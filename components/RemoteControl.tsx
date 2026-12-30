"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { usePageHidden } from "@/hooks/usePageHidden";
import { RemoteIcon } from "./SidebarIcons";
import {
  fetchRemoteStatus,
  notifyRemoteStatus,
  postRemoteAction,
  REMOTE_STATUS_EVENT,
  type RemoteStatus,
  type RemoteStatusEventDetail,
} from "@/lib/remote-client";

export type { RemoteStatus };

const HOST_HISTORY_KEY = "pi-web:remote-host-history";
export const HOST_HISTORY_LIMIT = 10;

/** The stored host list: JSON strings, trimmed, deduped, newest first. */
export function parseHostHistory(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: string[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "string") continue;
      const trimmed = entry.trim();
      if (!trimmed || entries.includes(trimmed)) continue;
      entries.push(trimmed);
      if (entries.length >= HOST_HISTORY_LIMIT) break;
    }
    return entries;
  } catch {
    return [];
  }
}

/** Moves `value` to the front, dropping a previous copy and anything past the cap. */
export function addHostHistoryEntry(current: string[], value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return current;
  return [trimmed, ...current.filter((entry) => entry !== trimmed)].slice(0, HOST_HISTORY_LIMIT);
}

/** The configured host joins the list when it is not already in it. */
export function mergeHostOptions(history: string[], stateHost: string | undefined): string[] {
  const trimmed = stateHost?.trim();
  return trimmed && !history.includes(trimmed) ? [...history, trimmed] : history;
}

function loadHostHistory(): string[] {
  try {
    return parseHostHistory(window.localStorage.getItem(HOST_HISTORY_KEY));
  } catch {
    return [];
  }
}

function saveHostHistory(history: string[]): void {
  try {
    window.localStorage.setItem(HOST_HISTORY_KEY, JSON.stringify(history));
  } catch {
    // Persistence is best-effort.
  }
}

export function RemoteControl({ sessionId, onChange }: {
  sessionId: string | null;
  onChange: (status: RemoteStatus | null) => void;
}) {
  const { t } = useI18n();
  const pageHidden = usePageHidden();
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [host, setHost] = useState("");
  const [hostHistory, setHostHistory] = useState<string[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const hostInputRef = useRef<HTMLInputElement>(null);
  const skipFocusOpenRef = useRef(false);
  const listboxId = useId();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyStatus = useCallback((next: RemoteStatus | null) => {
    setStatus(next);
    onChange(next);
  }, [onChange]);

  const refresh = useCallback(async () => {
    if (!sessionId) { applyStatus(null); return; }
    try {
      const next = await fetchRemoteStatus(sessionId);
      applyStatus(next);
      if (next.state?.username) setUsername((current) => current || next.state?.username || "");
      if (next.state?.host) setHost((current) => current || next.state?.host || "");
    } catch {
      applyStatus(null);
    }
  }, [applyStatus, sessionId]);

  useEffect(() => {
    if (pageHidden) return;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 5000);
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [refresh, pageHidden]);

  useEffect(() => {
    if (!sessionId) return;
    const onStatus = (event: Event) => {
      const detail = (event as CustomEvent<RemoteStatusEventDetail>).detail;
      if (detail?.sessionId === sessionId) applyStatus(detail.status);
    };
    window.addEventListener(REMOTE_STATUS_EVENT, onStatus);
    return () => window.removeEventListener(REMOTE_STATUS_EVENT, onStatus);
  }, [applyStatus, sessionId]);

  useEffect(() => {
    setHostHistory(loadHostHistory());
  }, []);

  const rememberHost = useCallback((value: string) => {
    const next = addHostHistoryEntry(hostHistory, value);
    if (next === hostHistory) return;
    setHostHistory(next);
    saveHostHistory(next);
  }, [hostHistory]);

  const focusHostInput = useCallback(() => {
    skipFocusOpenRef.current = true;
    hostInputRef.current?.focus();
    skipFocusOpenRef.current = false;
  }, []);

  const chooseHost = useCallback((entry: string) => {
    setHost(entry);
    setHistoryOpen(false);
    setActiveIndex(-1);
    focusHostInput();
  }, [focusHostInput]);

  const connected = Boolean(status?.connected);
  const remoteCwd = status?.state?.cwd ?? "";
  const trimmedHost = host.trim();

  const post = useCallback(async (action: string, extra: Record<string, unknown> = {}) => {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    let trustedHostKey: string | undefined;
    try {
      const data = await postRemoteAction(sessionId, action, extra);
      trustedHostKey = data.state?.trustedHostKey;
      applyStatus(data);
      notifyRemoteStatus(sessionId, data);
      setPassword("");
      setOpen(false);
      if (trustedHostKey) setError(t("remote.hostKeyTrusted", { fingerprint: trustedHostKey }));
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      const known = message === "Username and host are required"
        ? "remote.credentialsRequired"
        : message === "Invalid username or host"
          ? "remote.invalidCredentials"
          : message === "Remote is disconnected"
            ? "remote.disconnectedError"
            : message === "Remote session is not available"
              ? "remote.sessionUnavailable"
              : null;
      setError(known ? t(known) : message);
    } finally {
      setBusy(false);
    }
  }, [applyStatus, sessionId, t]);

  if (!sessionId) return null;
  const label = status?.state?.label || status?.state?.host || "remote";
  const hostOptions = mergeHostOptions(hostHistory, status?.state?.host);

  return (
    <div style={{ padding: "4px 10px", borderBottom: "1px solid var(--border)", fontSize: 11 }}>
      {connected ? (
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <RemoteIcon size={13} />
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)" }} title={`${label}: ${remoteCwd}`}>
            {t("remote.connected", { label })}
          </span>
          <button type="button" disabled={busy} onClick={() => void post("disconnect")} style={{ fontSize: 11 }}>{t("remote.disconnect")}</button>
        </div>
      ) : open ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const user = username.trim();
            const hostname = host.trim();
            if (!user || !hostname) return;
            rememberHost(hostname);
            setHistoryOpen(false);
            setActiveIndex(-1);
            void post("connect", { username: user, host: hostname, ...(password ? { password } : {}) });
          }}
          style={{ display: "flex", flexDirection: "column", gap: 4 }}
        >
          <div
            style={{ position: "relative" }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setHistoryOpen(false);
                setActiveIndex(-1);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && historyOpen) {
                setHistoryOpen(false);
                setActiveIndex(-1);
              }
            }}
          >
            <input
              ref={hostInputRef}
              autoFocus
              value={host}
              role="combobox"
              aria-expanded={historyOpen}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-activedescendant={historyOpen && activeIndex >= 0 && activeIndex < hostOptions.length ? `${listboxId}-option-${activeIndex}` : undefined}
              onChange={(event) => { setHost(event.target.value); setActiveIndex(-1); }}
              onFocus={() => {
                if (!skipFocusOpenRef.current && hostOptions.length > 0) {
                  setHistoryOpen(true);
                  setActiveIndex(-1);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  if (!historyOpen) {
                    setHistoryOpen(true);
                    setActiveIndex(hostOptions.length > 0 ? 0 : -1);
                  } else if (hostOptions.length > 0) {
                    setActiveIndex((current) => (current + 1) % hostOptions.length);
                  }
                } else if (event.key === "ArrowUp" && historyOpen && hostOptions.length > 0) {
                  event.preventDefault();
                  setActiveIndex((current) => (current <= 0 ? hostOptions.length - 1 : current - 1));
                } else if (event.key === "Enter" && historyOpen && activeIndex >= 0 && hostOptions[activeIndex]) {
                  event.preventDefault();
                  chooseHost(hostOptions[activeIndex]);
                }
              }}
              placeholder={t("remote.host")}
              aria-label={t("remote.host")}
              disabled={busy}
              style={{ width: "100%", boxSizing: "border-box", fontSize: 11, padding: "3px 5px" }}
            />
            {historyOpen && (
              <div
                id={listboxId}
                role="listbox"
                aria-label={t("remote.hostHistory")}
                style={{
                  position: "absolute", top: "100%", left: 0, right: 0, zIndex: 50,
                  marginTop: 2, maxHeight: 160, overflowY: "auto",
                  border: "1px solid var(--border)", borderRadius: 6,
                  background: "var(--bg)", boxShadow: "0 4px 16px rgba(0,0,0,0.12)",
                  display: "flex", flexDirection: "column",
                }}
              >
                {hostOptions.length === 0 ? (
                  <span style={{ padding: "4px 6px", fontSize: 11, color: "var(--text-dim)" }}>{t("remote.hostHistoryEmpty")}</span>
                ) : hostOptions.map((entry, index) => {
                  const highlighted = index === activeIndex || entry === trimmedHost;
                  return (
                    <button
                      key={entry}
                      id={`${listboxId}-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={entry === trimmedHost}
                      tabIndex={-1}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => chooseHost(entry)}
                      title={entry}
                      style={{
                        border: "none", background: highlighted ? "var(--bg-selected)" : "none",
                        color: "var(--text)", cursor: "pointer", textAlign: "left",
                        fontSize: 11, padding: "4px 6px",
                        overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                      }}
                    >
                      {entry}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder={t("remote.username")}
            aria-label={t("remote.username")}
            disabled={busy}
            style={{ fontSize: 11, padding: "3px 5px" }}
          />
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={t("remote.password")}
            aria-label={t("remote.password")}
            disabled={busy}
            style={{ fontSize: 11, padding: "3px 5px" }}
          />
          <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <button type="submit" disabled={busy || !username.trim() || !host.trim()}>{busy ? t("remote.connecting") : t("remote.connect")}</button>
            <button type="button" disabled={busy} onClick={() => { setOpen(false); setError(null); }}>{t("remote.cancel")}</button>
          </div>
        </form>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text-dim)" }} title={status?.state?.command || undefined}>{status?.configured ? `${t("remote.disconnected")}${status.state?.command ? ` (${status.state.command})` : ""}` : t("remote.localFiles")}</span>
          <button type="button" className="sidebar-tool-button" title={t("remote.connectRemote")} aria-label={t("remote.connectRemote")} disabled={busy} onClick={() => setOpen(true)}>
            <RemoteIcon size={13} />
          </button>
        </div>
      )}
      {error && <div role="alert" style={{ color: "var(--danger)", marginTop: 3, wordBreak: "break-word" }}>{error}</div>}
    </div>
  );
}
