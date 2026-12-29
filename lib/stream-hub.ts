import { STREAM_HUB_HEARTBEAT_MS, STREAM_HUB_MAX_CHANNELS } from "./stream-hub-wire";

/**
 * The server's end of a browser's one connection for all its event streams (lib/stream-hub-wire.ts).
 * A channel is a route's own SSE response, read here and passed on with its number in front, so the
 * routes know nothing of it: their abort signal, their queue limits and their heartbeats work as on
 * a connection of their own. A channel is read only while the connection takes more, so a client
 * that stops reading fills the route's queue, whose policy (dropping deltas, closing) then decides.
 */

const encoder = new TextEncoder();
/** What waits in the connection itself; the rest of a backlog stays in each route's queue. */
const HIGH_WATER_MARK_BYTES = 64 * 1024;

class StreamHub {
  private readonly channels = new Map<number, AbortController>();
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  private waiting: (() => void)[] = [];
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private ended = false;
  readonly stream: ReadableStream<Uint8Array>;
  private readonly onEnd: () => void;

  constructor(signal: AbortSignal, onEnd: () => void) {
    this.onEnd = onEnd;
    this.stream = new ReadableStream<Uint8Array>({
      start: (controller) => { this.controller = controller; },
      pull: () => this.wake(),
      cancel: () => this.end(),
    }, { highWaterMark: HIGH_WATER_MARK_BYTES, size: (chunk) => chunk.byteLength });
    this.heard();
    this.heartbeat = setInterval(() => this.heard(), STREAM_HUB_HEARTBEAT_MS);
    if (signal.aborted) this.end();
    else signal.addEventListener("abort", () => this.end(), { once: true });
  }

  /** Something on the wire, so that the client knows the connection it changes is still there. */
  heard(): void {
    // A full queue is no silence: the client has yet to read what waits.
    if (this.controller && (this.controller.desiredSize ?? 0) > 0) this.controller.enqueue(encoder.encode(":\n\n"));
  }

  async open(channel: number, respond: (signal: AbortSignal) => Promise<Response>): Promise<void> {
    if (this.ended || this.channels.has(channel) || this.channels.size >= STREAM_HUB_MAX_CHANNELS) return;
    const abort = new AbortController();
    this.channels.set(channel, abort);
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      const { ok, body } = await respond(abort.signal);
      if (!abort.signal.aborted && ok && body) {
        reader = body.getReader();
        await this.send(channel, encoder.encode("x:open\n\n"), abort.signal);
        while (!abort.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          await this.send(channel, value, abort.signal);
        }
      } else {
        await body?.cancel();
      }
    } catch {
      // The route ended its stream with an error (its client was too far behind): the channel closes.
    }
    void reader?.cancel().catch(() => {});
    if (abort.signal.aborted) return;
    await this.send(channel, encoder.encode("x:close\n\n"), abort.signal);
    abort.abort();
    this.channels.delete(channel);
  }

  close(channel: number): void {
    this.channels.get(channel)?.abort();
    this.channels.delete(channel);
    this.wake();
  }

  /** `error`: break the response off, as a server that stops must (closeAllStreamHubs()). */
  end(error?: Error): void {
    if (this.ended) return;
    this.ended = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const abort of this.channels.values()) abort.abort();
    this.channels.clear();
    try {
      if (error) this.controller?.error(error);
      else this.controller?.close();
    } catch { /* the client is gone */ }
    this.controller = null;
    this.wake();
    this.onEnd();
  }

  /** `block`: one whole SSE block, which every route enqueues as one chunk. */
  private async send(channel: number, block: Uint8Array, signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.controller && (this.controller.desiredSize ?? 0) <= 0) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    if (signal.aborted || !this.controller) return;
    const prefix = encoder.encode(`c:${channel}\n`);
    const chunk = new Uint8Array(prefix.byteLength + block.byteLength);
    chunk.set(prefix);
    chunk.set(block, prefix.byteLength);
    this.controller.enqueue(chunk);
  }

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = [];
    for (const resolve of waiting) resolve();
  }
}

// instrumentation.ts and the route handlers each have their own copy of this module: Symbol.for +
// globalThis shares one registry (as in lib/agent-event-stream.ts).
const HUB_REGISTRY: symbol = Symbol.for("pi-web:stream-hubs");

function hubs(): Map<string, StreamHub> {
  const store = globalThis as Record<symbol, unknown>;
  return (store[HUB_REGISTRY] ??= new Map<string, StreamHub>()) as Map<string, StreamHub>;
}

/** Null when the id is taken: it names one connection. */
export function openStreamHub(id: string, signal: AbortSignal): StreamHub | null {
  const registry = hubs();
  if (registry.has(id)) return null;
  const hub = new StreamHub(signal, () => registry.delete(id));
  if (!signal.aborted) registry.set(id, hub);
  return hub;
}

export function getStreamHub(id: string): StreamHub | undefined {
  return hubs().get(id);
}

/** On a shutdown signal: Next waits for every response to end, and a plain close() does not end this one. */
export function closeAllStreamHubs(): void {
  for (const hub of [...hubs().values()]) hub.end(new Error("pi-web server shutting down"));
}
