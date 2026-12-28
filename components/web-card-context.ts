"use client";

import { createContext, useContext, useMemo } from "react";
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
  /** Claimed custom requests the cards answer: tool call id → its open request. */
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

/** A nested call (`ctx.executeTool()`) with an open web card request. */
export type NestedWebCard = {
  toolCallId: string;
  requestId: string;
  name: string;
  args: unknown;
};

/** What a tool call's block needs to draw the cards its nested calls opened. */
export type NestedWebCardHost = {
  sessionId: string;
  cwd: string;
  answer: (requestId: string, value: unknown) => void;
  fallBack: (requestId: string) => void;
};

const NO_NESTED_CARDS: NestedWebCard[] = [];

/** The open nested-call web cards a call made through `ctx.executeTool()`, e.g. a codemode script. */
export function useNestedWebCards(parentCallId: string): NestedWebCard[] {
  const context = useContext(WebCardContext);
  return useMemo(() => {
    if (!context) return NO_NESTED_CARDS;
    const prefix = `${parentCallId}/`;
    const found: NestedWebCard[] = [];
    for (const [toolCallId, wait] of context.waits) {
      if (!toolCallId.startsWith(prefix) || !wait.nestedTool) continue;
      if (!context.cards.has(wait.nestedTool.name)) continue;
      found.push({
        toolCallId,
        requestId: wait.requestId,
        name: wait.nestedTool.name,
        args: wait.nestedTool.args,
      });
    }
    return found.length > 0 ? found : NO_NESTED_CARDS;
  }, [context, parentCallId]);
}

/** The chat's card host for nested cards, or null when no card exists in this session. */
export function useWebCardHost(): NestedWebCardHost | null {
  const context = useContext(WebCardContext);
  if (!context) return null;
  return {
    sessionId: context.sessionId,
    cwd: context.cwd,
    answer: context.answer,
    fallBack: context.fallBack,
  };
}
