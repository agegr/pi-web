"use client";

import { useCallback } from "react";
import { openWebCardChannel } from "@/lib/web-card-channel-client";
import { loadWebCardModule, WebCardFrame } from "./WebCardFrame";

/** A command's web card: the open custom request whose `custom()` claimed it. */
export type PluginUiCardRequest = { id: string; webCard?: { placement: "float" | "panel"; props?: unknown } | { toolCallId: string } };

/**
 * The card a command's `custom()` named (ADR 0008), drawn for its open request: in the
 * extension panel's place, or filling a right-panel tab. It answers with `done`/`cancel` and
 * sends the extension messages; a card that fails hands the request back to the TUI lines.
 */
export function PluginUiCard({ sessionId, request, title, fill = false, onAnswer, onMessage, onFallBack }: {
  sessionId: string;
  request: PluginUiCardRequest;
  /** The frame's accessible name. */
  title: string;
  fill?: boolean;
  onAnswer: (requestId: string, value: unknown) => void;
  onMessage: (requestId: string, message: unknown) => void;
  onFallBack: (requestId: string) => void;
}) {
  const requestId = request.id;
  const loadModule = useCallback(
    () => loadWebCardModule({ session: sessionId, request: requestId }),
    [requestId, sessionId],
  );
  const onConnect = useCallback(
    (id: string, port: MessagePort) => openWebCardChannel(sessionId, id, port),
    [sessionId],
  );
  const onFailed = useCallback(() => {}, []);
  const props = request.webCard && "placement" in request.webCard ? request.webCard.props : undefined;
  return (
    <WebCardFrame
      title={title}
      loadModule={loadModule}
      props={props}
      requestId={requestId}
      fill={fill}
      onAnswer={onAnswer}
      onMessage={onMessage}
      onConnect={onConnect}
      onFallBack={onFallBack}
      onFailed={onFailed}
    />
  );
}

/** Whether a custom request is drawn by its command's card: claimed by one, which has not failed. */
export function showsPluginUiCard(request: PluginUiCardRequest, fallbacks: ReadonlySet<string>): boolean {
  return request.webCard !== undefined && "placement" in request.webCard && !fallbacks.has(request.id);
}
