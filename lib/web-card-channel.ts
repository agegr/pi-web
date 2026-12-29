import { clearTerminalInputWriters, orderedTerminalInput, type TerminalInputState } from "./terminal-input-order";

// A command card's binary channel (ADR 0008): messages of bytes both ways between the card in the
// page and the extension that claimed its request with `onConnect`, for what JSON props and
// messages cannot carry (a live picture, a pointer). The card's frame has no network, so the page
// opens it: one streamed GET down, and POSTs up in the order they were sent. Everything between
// the two ends is pi-web's own and may change in any release.

/** The longest message either way. */
export const WEB_CARD_CHANNEL_MAX_MESSAGE = 1024 * 1024;
/** The longest body of one POST: a full message with its length, and small ones beside it. */
export const WEB_CARD_CHANNEL_MAX_BODY = 2 * WEB_CARD_CHANNEL_MAX_MESSAGE;
/** How often an empty message goes down, so that the page notices a connection that is gone. */
export const WEB_CARD_CHANNEL_HEARTBEAT_MS = 15_000;
/** A page this far behind is not coming back to it: the channel closes, and the card may open another. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
export const WEB_CARD_CHANNEL_ID = /^[a-f0-9]{32}$/;

const LENGTH_BYTES = 4;

/** Messages one after the other, each behind its length. An empty one is a heartbeat, which no end hears of. */
export function encodeChannelMessages(messages: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(messages.reduce((size, message) => size + LENGTH_BYTES + message.byteLength, 0));
  const view = new DataView(body.buffer);
  let at = 0;
  for (const message of messages) {
    view.setUint32(at, message.byteLength, true);
    body.set(message, at + LENGTH_BYTES);
    at += LENGTH_BYTES + message.byteLength;
  }
  return body;
}

/** Puts messages back together from bytes that arrive in any pieces. Each message has a buffer of its own. */
export class ChannelMessageReader {
  private rest: Uint8Array = new Uint8Array(0);
  private readonly take: (message: Uint8Array<ArrayBuffer>) => void;

  constructor(take: (message: Uint8Array<ArrayBuffer>) => void) {
    this.take = take;
  }

  /** Throws on a length nothing sends: what follows cannot be read. */
  push(chunk: Uint8Array): void {
    let bytes = chunk;
    if (this.rest.byteLength > 0) {
      bytes = new Uint8Array(this.rest.byteLength + chunk.byteLength);
      bytes.set(this.rest);
      bytes.set(chunk, this.rest.byteLength);
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    while (bytes.byteLength - at >= LENGTH_BYTES) {
      const length = view.getUint32(at, true);
      if (length > WEB_CARD_CHANNEL_MAX_MESSAGE) throw new Error(`A channel message of ${length} bytes`);
      if (bytes.byteLength - at - LENGTH_BYTES < length) break;
      const message = new Uint8Array(length);
      message.set(bytes.subarray(at + LENGTH_BYTES, at + LENGTH_BYTES + length));
      at += LENGTH_BYTES + length;
      if (length > 0) this.take(message);
    }
    this.rest = bytes.slice(at);
  }

  /** Whether what came so far ends with a whole message. */
  get isWhole(): boolean {
    return this.rest.byteLength === 0;
  }
}

/** The extension's end of one page's channel. */
export type WebCardConnection = {
  /** False once it is closed. Throws for a message over 1 MiB. */
  send(message: Uint8Array): boolean;
  close(): void;
};

/** What the extension does with a page's channel, returned by the claim's `onConnect`. */
export type WebCardConnectionHandlers = {
  onMessage?: (message: Uint8Array) => void;
  onClose?: () => void;
};

export type WebCardConnect = (connection: WebCardConnection) => WebCardConnectionHandlers | void;

type OpenChannel = {
  requestId: string;
  receive: (body: Uint8Array) => void;
  /** Requests the page sent side by side, held until those before them are here (`terminal-input-order.ts`). */
  order: Map<string, TerminalInputState<Uint8Array>>;
  close: () => void;
};

/** One session's open channels, by the id the page gave each. */
export class WebCardChannels {
  private readonly channels = new Map<string, OpenChannel>();
  private readonly onError: (requestId: string, error: unknown) => void;

  constructor(onError: (requestId: string, error: unknown) => void) {
    this.onError = onError;
  }

  /**
   * Opens channel `id` for a page of the request: what the extension sends it, as the response's
   * body. Null when the id is taken, or the extension failed to take the channel.
   */
  connect(requestId: string, id: string, connect: WebCardConnect, signal: AbortSignal): ReadableStream<Uint8Array> | null {
    if (this.channels.has(id)) return null;
    let handlers: WebCardConnectionHandlers = {};
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const nothing = new Uint8Array(0);
    const heartbeat = setInterval(() => send(nothing), WEB_CARD_CHANNEL_HEARTBEAT_MS);
    heartbeat.unref?.();
    const order: OpenChannel["order"] = new Map();
    const run = (act: () => void) => {
      try {
        act();
      } catch (error) {
        this.onError(requestId, error);
      }
    };
    const close = () => {
      if (this.channels.get(id) !== channel) return;
      this.channels.delete(id);
      clearInterval(heartbeat);
      signal.removeEventListener("abort", close);
      clearTerminalInputWriters(order);
      try {
        controller.close();
      } catch {
        // The page left: its stream is cancelled already.
      }
      run(() => handlers.onClose?.());
    };
    const send = (message: Uint8Array): boolean => {
      if (this.channels.get(id) !== channel) return false;
      if ((controller.desiredSize ?? 0) <= 0) {
        close();
        return false;
      }
      controller.enqueue(encodeChannelMessages([message]));
      return true;
    };
    const channel: OpenChannel = {
      requestId,
      order,
      close,
      receive: (body) => {
        const reader = new ChannelMessageReader((message) => {
          // The extension may have closed it at an earlier message of the same request.
          if (this.channels.get(id) === channel) run(() => handlers.onMessage?.(message));
        });
        reader.push(body);
        if (!reader.isWhole) throw new Error("A channel message was cut off");
      },
    };
    this.channels.set(id, channel);
    const stream = new ReadableStream<Uint8Array>(
      { start: (given) => { controller = given; }, cancel: close },
      { highWaterMark: MAX_BUFFERED_BYTES, size: (chunk) => chunk.byteLength },
    );
    // The first one tells the page that the channel is there to send to.
    send(nothing);
    signal.addEventListener("abort", close, { once: true });
    if (signal.aborted) close();
    else {
      try {
        handlers = connect({
          send: (message) => {
            if (message.byteLength > WEB_CARD_CHANNEL_MAX_MESSAGE) {
              throw new RangeError(`A card's channel takes messages up to ${WEB_CARD_CHANNEL_MAX_MESSAGE} bytes, not ${message.byteLength}`);
            }
            return message.byteLength === 0 ? this.channels.get(id) === channel : send(message);
          },
          close,
        }) ?? {};
      } catch (error) {
        // Nobody would hear the page: it gets no channel, not one that looks open.
        close();
        this.onError(requestId, error);
        return null;
      }
      // Closed while the extension was opening it: its handlers were not known yet.
      if (this.channels.get(id) !== channel) run(() => handlers.onClose?.());
    }
    return stream;
  }

  /**
   * Takes one POST of the page's messages, once every one before it is taken. `lost` when one
   * before it never came or it cannot be read; the channel is closed then, never a message skipped.
   */
  async receive(requestId: string, id: string, seq: number, body: Uint8Array): Promise<"taken" | "lost" | "gone"> {
    const channel = this.channels.get(id);
    if (!channel || channel.requestId !== requestId) return "gone";
    let taken = false;
    try {
      taken = await orderedTerminalInput(channel.order, "page", seq, body, channel.receive);
    } catch {
      // A body that is no message.
    }
    if (taken) return "taken";
    if (this.channels.get(id) !== channel) return "gone";
    channel.close();
    return "lost";
  }

  /** The request is over, or answered by its TUI lines: its pages' channels go with it. */
  closeRequest(requestId: string): void {
    for (const channel of [...this.channels.values()]) if (channel.requestId === requestId) channel.close();
  }
}
