"use client";

import { useCallback } from "react";
import type { WebCardTool } from "@/lib/web-card-shell";
import { loadWebCardModule, WebCardFrame } from "./WebCardFrame";

// A tool call's web card body (ADR 0008). A card that fails falls back to the default tool
// card, and a request it was to answer goes back to the extension's own panel.
export function PluginToolCard({ sessionId, cwd, tool, requestId, moduleRequestId, onAnswer, onFallBack, onFailed }: {
  sessionId: string;
  cwd: string;
  tool: WebCardTool;
  /** The open request this card answers, or null. */
  requestId: string | null;
  /** The request whose module to load, when it is not the tool's own card (a nested call). */
  moduleRequestId?: string;
  onAnswer: (requestId: string, value: unknown) => void;
  onFallBack: (requestId: string) => void;
  /** The card could not run: the tool card shows its default body instead. */
  onFailed: () => void;
}) {
  const loadModule = useCallback(
    () => loadWebCardModule(
      moduleRequestId
        ? { session: sessionId, request: moduleRequestId }
        : { session: sessionId, cwd, tool: tool.name },
    ),
    [cwd, moduleRequestId, sessionId, tool.name],
  );
  return (
    <WebCardFrame
      title={tool.name}
      loadModule={loadModule}
      tool={tool}
      requestId={requestId}
      onAnswer={onAnswer}
      onFallBack={onFallBack}
      onFailed={onFailed}
    />
  );
}
