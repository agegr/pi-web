"use client";

import { createContext, useContext } from "react";
import type { WebCardWait } from "@/lib/types";

/**
 * What a chat's tool cards need to draw a web plugin (ADR 0008): which tools have a card in
 * this session, which calls wait on one, and how a card answers or gives up.
 */
export type WebCardContextValue = {
  sessionId: string;
  cwd: string;
  /** Tool names with a card in this session. */
  cards: ReadonlySet<string>;
  /** Claimed custom requests the cards answer, by tool call id. */
  waits: ReadonlyMap<string, WebCardWait>;
  answer: (requestId: string, value: unknown) => void;
  /** The card could not take the request: show the extension's panel instead. */
  fallBack: (requestId: string) => void;
};

export const WebCardContext = createContext<WebCardContextValue | null>(null);

export type WebCardForCall = {
  sessionId: string;
  cwd: string;
  /** The open request this call's card answers, if any. */
  requestId: string | null;
  answer: (requestId: string, value: unknown) => void;
  fallBack: (requestId: string) => void;
};

export function useWebCardForCall(toolName: string, toolCallId: string): WebCardForCall | null {
  const context = useContext(WebCardContext);
  if (!context || !context.cards.has(toolName)) return null;
  return {
    sessionId: context.sessionId,
    cwd: context.cwd,
    requestId: context.waits.get(toolCallId)?.requestId ?? null,
    answer: context.answer,
    fallBack: context.fallBack,
  };
}
