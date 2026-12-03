import { stripAnsi } from "./ansi";
import type { ExtensionUiRequest } from "./types";

export type LongLivedUiRequest = Extract<ExtensionUiRequest, { method: "custom" }>;

/** A long-lived UI's panel tab: `extension:<request id>`, named by its first words. */
export interface LongLivedUiTab {
  id: string;
  requestId: string;
  label: string;
}

/** What a tab needs to draw a request's web card: the session, and the cards that gave up. */
export interface LongLivedUiCards {
  sessionId: string | null;
  /** Requests whose card failed: they show the extension's TUI lines instead. */
  fallbacks: ReadonlySet<string>;
}

/** Where a tab's input goes: keys to the TUI component, a card's answer and messages. */
export interface LongLivedUiHandlers {
  input(request: LongLivedUiRequest, data: string): void;
  answer(requestId: string, value: unknown): void;
  message(requestId: string, message: unknown): void;
  fallBack(requestId: string): void;
}

/**
 * The main chat's long-lived custom UIs, handed to the right panel: each a command's web card
 * placed in the panel, with its TUI lines as the fallback. The chat sets the list on each
 * render the extension sends; the panel's tabs read `getTabs()`, which keeps its identity
 * until a UI opens, closes or is renamed, and only the open tab reads the request.
 */
export interface LongLivedUiFeed {
  subscribe(listener: () => void): () => void;
  getRequests(): readonly LongLivedUiRequest[];
  getTabs(): readonly LongLivedUiTab[];
  getCards(): LongLivedUiCards;
  set(requests: readonly LongLivedUiRequest[]): void;
  setCards(cards: LongLivedUiCards): void;
  send(requestId: string, data: string): void;
  /**
   * The tab's close button: a card closes as its `cancel()` would. The TUI lines a failed card
   * left get Esc, the key pi's own components cancel on, so the component closes itself.
   */
  close(requestId: string): void;
  readonly handlers: Omit<LongLivedUiHandlers, "input">;
}

export const LONG_LIVED_UI_TAB_PREFIX = "extension:";

/** The first line with words, without the box drawing around a TUI title. */
export function longLivedUiLabel(lines: readonly string[]): string {
  for (const line of lines) {
    const words = stripAnsi(line).replace(/[─-▟]+/g, " ").replace(/\s+/g, " ").trim();
    if (/[\p{L}\p{N}]/u.test(words)) return words;
  }
  return "";
}

const NO_CARDS: LongLivedUiCards = { sessionId: null, fallbacks: new Set() };

export function createLongLivedUiFeed(handlers: LongLivedUiHandlers): LongLivedUiFeed {
  let requests: readonly LongLivedUiRequest[] = [];
  let tabs: readonly LongLivedUiTab[] = [];
  let cards = NO_CARDS;
  const listeners = new Set<() => void>();
  return {
    handlers: {
      answer: (requestId, value) => handlers.answer(requestId, value),
      message: (requestId, message) => handlers.message(requestId, message),
      fallBack: (requestId) => handlers.fallBack(requestId),
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getRequests: () => requests,
    getTabs: () => tabs,
    getCards: () => cards,
    setCards(next) {
      if (next.sessionId === cards.sessionId && next.fallbacks === cards.fallbacks) return;
      cards = next;
      for (const listener of listeners) listener();
    },
    set(next) {
      if (next === requests) return;
      requests = next;
      const nextTabs = next.map((request) => ({
        id: `${LONG_LIVED_UI_TAB_PREFIX}${request.id}`,
        requestId: request.id,
        label: longLivedUiLabel(request.lines),
      }));
      const same = nextTabs.length === tabs.length
        && nextTabs.every((tab, index) => tab.id === tabs[index].id && tab.label === tabs[index].label);
      if (!same) tabs = nextTabs;
      for (const listener of listeners) listener();
    },
    send(requestId, data) {
      const request = requests.find((item) => item.id === requestId);
      if (request) handlers.input(request, data);
    },
    close(requestId) {
      const request = requests.find((item) => item.id === requestId);
      if (!request) return;
      if (request.webCard && "placement" in request.webCard && !cards.fallbacks.has(requestId)) handlers.answer(requestId, undefined);
      else handlers.input(request, "\x1b");
    },
  };
}
