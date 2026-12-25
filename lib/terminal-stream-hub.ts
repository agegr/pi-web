import { randomUUID } from "crypto";
import { subscribeTerminal, type TerminalEvent } from "./terminal-manager";

export type MultiplexTerminalEvent =
  | { type: "ready"; stream: string }
  | ({ id: string } & TerminalEvent)
  | { type: "missing"; id: string };

export interface TerminalSubscribeRequest {
  id: string;
  after?: number;
}

export interface TerminalStreamHandle {
  readonly id: string;
  subscribe(id: string, after?: number): boolean;
  unsubscribe(id: string): boolean;
  close(reason?: Error): void;
}

// Route handlers can be bundled into separate module graphs (see lib/page-stream-registry.ts):
// Symbol.for + globalThis keeps GET /api/terminal/events and POST /api/terminal/events on one hub.
const TERMINAL_STREAMS_KEY = Symbol.for("pi-web:terminal-event-streams");
const TERMINAL_STREAMS_SHUTDOWN_KEY = Symbol.for("pi-web:terminal-event-streams-shutdown");

function streamRegistry(): Map<string, TerminalStreamHandle> {
  const store = globalThis as Record<symbol, unknown>;
  let map = store[TERMINAL_STREAMS_KEY];
  if (!(map instanceof Map)) {
    map = new Map<string, TerminalStreamHandle>();
    store[TERMINAL_STREAMS_KEY] = map;
  }
  if (!store[TERMINAL_STREAMS_SHUTDOWN_KEY]) {
    store[TERMINAL_STREAMS_SHUTDOWN_KEY] = true;
    const shutdown = () => closeAllTerminalStreams(new Error("pi-web server shutting down"));
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }
  return map as Map<string, TerminalStreamHandle>;
}

/**
 * Registers one multiplexed terminal SSE stream until its returned release runs.
 * Live events are forwarded via `emit`; terminal `exit` and `closed` detach only that
 * terminal so the other open terminals keep using the same HTTP/1.1 connection.
 */
export function openTerminalStream(
  emit: (event: MultiplexTerminalEvent, options?: { essential?: boolean }) => boolean,
  onClose: (reason?: Error) => void,
  id: string = randomUUID(),
): { id: string; release: () => void } {
  const subscriptions = new Map<string, () => void>();
  let closed = false;

  const detach = (terminalId: string): boolean => {
    const unsubscribe = subscriptions.get(terminalId);
    if (!unsubscribe) return false;
    subscriptions.delete(terminalId);
    unsubscribe();
    return true;
  };

  const handle: TerminalStreamHandle = {
    id,
    subscribe(terminalId, after) {
      if (closed) return false;
      detach(terminalId);
      let activeUnsubscribe: (() => void) | null = null;
      const forward = (event: TerminalEvent) => {
        if (closed) return;
        const terminalEnded = event.type === "exit" || event.type === "closed";
        if (terminalEnded && activeUnsubscribe && subscriptions.get(terminalId) === activeUnsubscribe) {
          subscriptions.delete(terminalId);
          activeUnsubscribe();
        }
        emit({ ...event, id: terminalId }, { essential: terminalEnded });
      };
      const subscription = subscribeTerminal(terminalId, forward, after);
      if (!subscription) {
        emit({ type: "missing", id: terminalId }, { essential: true });
        return false;
      }
      activeUnsubscribe = subscription.unsubscribe;
      subscriptions.set(terminalId, subscription.unsubscribe);
      if (!emit({ ...subscription.output, id: terminalId }, { essential: true })) {
        return true;
      }
      if (subscription.exited) {
        if (subscriptions.get(terminalId) === subscription.unsubscribe) {
          subscriptions.delete(terminalId);
          subscription.unsubscribe();
        }
        emit({ type: "exit", id: terminalId, exitCode: subscription.exitCode ?? 0 }, { essential: true });
      }
      return true;
    },
    unsubscribe(terminalId) {
      return detach(terminalId);
    },
    close(reason) {
      if (closed) return;
      onClose(reason);
    },
  };

  streamRegistry().set(id, handle);

  const release = () => {
    if (closed) return;
    closed = true;
    const registry = streamRegistry();
    if (registry.get(id) === handle) registry.delete(id);
    const unsubscribes = [...subscriptions.values()];
    subscriptions.clear();
    for (const unsubscribe of unsubscribes) unsubscribe();
  };

  return { id, release };
}

export function getTerminalStream(id: string): TerminalStreamHandle | undefined {
  return streamRegistry().get(id);
}

export function closeAllTerminalStreams(reason = new Error("Terminal event stream closed")): void {
  const handles = [...streamRegistry().values()];
  for (const handle of handles) handle.close(reason);
}
