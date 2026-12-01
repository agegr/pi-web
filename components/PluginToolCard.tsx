"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  parseWebCardFrameMessage,
  WEB_CARD_MAX_HEIGHT,
  WEB_CARD_READY_TIMEOUT_MS,
  WEB_CARD_THEME_VARIABLES,
  webCardShellHtml,
  type WebCardHostMessage,
  type WebCardSnapshot,
  type WebCardTool,
} from "@/lib/web-card-shell";

// One web plugin's card body (ADR 0008). The module runs in a sandboxed `srcDoc` frame; the
// page fetches it (same origin, with the web password's cookie) and hands it over as text.
// A card that fails, or does not start in time, falls back to the default tool card, and a
// request it was to answer goes back to the extension's own panel.

const moduleRequests = new Map<string, Promise<string>>();

function loadCardModule(sessionId: string, cwd: string, tool: string): Promise<string> {
  const key = `${sessionId}\u0000${cwd}\u0000${tool}`;
  let request = moduleRequests.get(key);
  if (!request) {
    const params = new URLSearchParams({ session: sessionId, cwd, tool });
    request = fetch(`/api/web-plugins?${params}`, { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error(`Card module: HTTP ${response.status}`);
      return response.text();
    });
    // A failed or edited module is fetched again by the next card that mounts.
    request.then(() => setTimeout(() => moduleRequests.delete(key), 2000), () => moduleRequests.delete(key));
    moduleRequests.set(key, request);
  }
  return request;
}

function readTheme(): { theme: Record<string, string>; colorScheme: "light" | "dark" } {
  const style = getComputedStyle(document.documentElement);
  const theme: Record<string, string> = {};
  for (const name of WEB_CARD_THEME_VARIABLES) {
    const value = style.getPropertyValue(name).trim();
    if (value) theme[name] = value;
  }
  const colorScheme = style.colorScheme.includes("dark") ? "dark" : "light";
  return { theme, colorScheme };
}

function useAppTheme() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    const refresh = () => setTheme((previous) => {
      const next = readTheme();
      return JSON.stringify(next) === JSON.stringify(previous) ? previous : next;
    });
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", refresh);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", refresh);
    };
  }, []);
  return theme;
}

export function PluginToolCard({ sessionId, cwd, tool, requestId, onAnswer, onFallBack, onFailed }: {
  sessionId: string;
  cwd: string;
  tool: WebCardTool;
  /** The open request this card answers, or null. */
  requestId: string | null;
  onAnswer: (requestId: string, value: unknown) => void;
  onFallBack: (requestId: string) => void;
  /** The card could not run: the tool card shows its default body instead. */
  onFailed: () => void;
}) {
  const { locale } = useI18n();
  const appTheme = useAppTheme();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(0);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const failedRef = useRef(false);
  const initSentRef = useRef(false);
  const shell = useMemo(() => webCardShellHtml(), []);

  const snapshot: WebCardSnapshot = useMemo(() => ({
    tool,
    theme: appTheme.theme,
    colorScheme: appTheme.colorScheme,
    locale,
    waiting: requestId !== null,
  }), [tool, appTheme, locale, requestId]);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const requestIdRef = useRef(requestId);
  requestIdRef.current = requestId;

  const fail = useCallback((reason: string) => {
    if (failedRef.current) return;
    failedRef.current = true;
    console.warn(`[pi-web] web card for ${tool.name} failed: ${reason}`);
    if (requestIdRef.current) onFallBack(requestIdRef.current);
    onFailed();
  }, [onFailed, onFallBack, tool.name]);

  useEffect(() => {
    let cancelled = false;
    loadCardModule(sessionId, cwd, tool.name).then(
      (text) => { if (!cancelled) setCode(text); },
      (error: unknown) => { if (!cancelled) fail(error instanceof Error ? error.message : String(error)); },
    );
    return () => { cancelled = true; };
  }, [cwd, fail, sessionId, tool.name]);

  const post = useCallback((message: WebCardHostMessage) => {
    frameRef.current?.contentWindow?.postMessage(message, "*");
  }, []);

  // The frame's load and the module's arrival can come in either order; a message posted
  // before the shell loaded would reach the frame's blank first document and be lost.
  useEffect(() => {
    if (code === null || !frameLoaded || initSentRef.current) return;
    initSentRef.current = true;
    post({ type: "pi-web-card:init", code, card: snapshotRef.current });
  }, [code, frameLoaded, post]);

  useEffect(() => {
    if (ready || code === null) return;
    const timer = window.setTimeout(() => fail("did not start in time"), WEB_CARD_READY_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [code, fail, ready]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const message = parseWebCardFrameMessage(event.data);
      if (!message) return;
      switch (message.type) {
        case "pi-web-card:ready":
          setReady(true);
          break;
        case "pi-web-card:error":
          fail(message.message);
          break;
        case "pi-web-card:resize":
          setHeight(Math.min(message.height, WEB_CARD_MAX_HEIGHT));
          break;
        case "pi-web-card:answer": {
          const id = requestIdRef.current;
          if (id) onAnswer(id, message.cancelled ? undefined : message.value);
          break;
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [fail, onAnswer]);

  useEffect(() => {
    if (ready) post({ type: "pi-web-card:update", card: snapshot });
  }, [post, ready, snapshot]);

  // A question the card now waits on takes the keyboard, as the extension's panel would.
  useEffect(() => {
    if (ready && requestId) frameRef.current?.focus();
  }, [ready, requestId]);

  return (
    <iframe
      ref={frameRef}
      title={tool.name}
      srcDoc={shell}
      sandbox="allow-scripts"
      onLoad={() => setFrameLoaded(true)}
      data-web-card={tool.name}
      style={{
        display: "block",
        width: "100%",
        height: ready ? height : 0,
        border: "none",
        background: "transparent",
        colorScheme: appTheme.colorScheme,
      }}
    />
  );
}
