"use client";

import { useCallback, useContext, useState } from "react";
import type { NestedToolCall } from "@/lib/types";
import type { WebCardTool } from "@/lib/web-card-shell";
import { WebCardContext, type WebCardContextValue } from "./web-card-context";
import { loadWebCardModule, WebCardFrame } from "./WebCardFrame";

// A tool call's web card body (ADR 0008). A card that fails falls back to the default tool
// card, and a request it was to answer goes back to the extension's own panel.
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
  const loadModule = useCallback(
    () => loadWebCardModule({ session: sessionId, cwd, tool: tool.name }),
    [cwd, sessionId, tool.name],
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

/**
 * The cards of the calls this one made (`ctx.executeTool()`, a codemode script's), which have no
 * tool card of their own. Each is drawn while it waits on an answer: once it has one, or its
 * request went to the extension's panel, the call is a line in its parent's list again.
 */
export function NestedToolCards({ parentCallId, divider }: { parentCallId: string; divider: string }) {
  const context = useContext(WebCardContext);
  if (!context) return null;
  return [...context.waits].map(([toolCallId, { requestId, nestedTool }]) => (
    nestedTool && toolCallId.startsWith(`${parentCallId}/`) && context.cards.has(nestedTool.name) && (
      <div key={requestId} style={{ borderTop: divider, background: "var(--bg)" }}>
        <NestedToolCard context={context} toolCallId={toolCallId} requestId={requestId} nestedTool={nestedTool} />
      </div>
    )
  ));
}

function NestedToolCard({ context, toolCallId, requestId, nestedTool }: {
  context: WebCardContextValue;
  toolCallId: string;
  requestId: string;
  nestedTool: NestedToolCall;
}) {
  // Kept: each render of the extension's component sends the request, and so its call, anew, and
  // a card is told only of what changed.
  const [tool] = useState<WebCardTool>(() => ({ toolCallId, ...nestedTool, status: "running" }));
  return (
    <PluginToolCard
      sessionId={context.sessionId}
      cwd={context.cwd}
      tool={tool}
      requestId={requestId}
      onAnswer={context.answer}
      onFallBack={context.fallBack}
      onFailed={noDefaultBody}
    />
  );
}

/** Falling back takes the request, and the card with it. */
const noDefaultBody = () => {};
