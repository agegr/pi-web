import { pageId } from "./page-debug";
import { watchConnections } from "./terminal-client";
import {
  ChannelMessageReader,
  encodeChannelMessages,
  WEB_CARD_CHANNEL_HEARTBEAT_MS,
  WEB_CARD_CHANNEL_MAX_MESSAGE,
} from "./web-card-channel";

/** Nothing for this long, heartbeats included: the connection is gone, whatever the browser thinks. */
const SILENCE_MS = WEB_CARD_CHANNEL_HEARTBEAT_MS * 2.5;
const POST_TIMEOUT_MS = 15_000;
/** What goes together in one request, unless a single message is longer. */
const MAX_BATCH_BYTES = 256 * 1024;

/**
 * The page's part of a card's binary channel (`lib/web-card-channel.ts`), between the card's port
 * and the server: a streamed GET down, and up to three POSTs side by side up, numbered so that the
 * server takes them in order, as a terminal's keys go (#2383). A card may send all the time, as
 * when it drags: three POSTs leaving together would also come back together, and nothing could go
 * for the rest of that round trip. So while one is out, the next waits for its share of the round
 * trip, and what the card sends meanwhile goes along. It says "open" to the card, then
 * hands messages both ways, and "close" once it is over for whatever reason. It is never opened
 * again by itself: what was on its way is lost, and only the card knows how to go on.
 */
export function openWebCardChannel(sessionId: string, requestId: string, port: MessagePort): () => void {
  // randomUUID() exists only on a secure page, which plain HTTP on a local network is not.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const query = new URLSearchParams({ session: sessionId, request: requestId, channel: id });
  const url = `/api/web-plugins/channel?${query}`;
  const connections = watchConnections(url);
  const ended = new AbortController();
  const queue: Uint8Array[] = [];
  let isOpen = false;
  let inFlight = 0;
  let seq = 0;
  let sentAt = 0;
  /** How long a POST has taken lately, in ms; 0 until the first answer. */
  let roundTrip = 0;
  let turn: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;

  const close = () => {
    if (ended.signal.aborted) return;
    ended.abort();
    clearTimeout(silence);
    clearTimeout(turn);
    connections.stop();
    queue.length = 0;
    port.postMessage("close");
    port.close();
  };
  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(close, SILENCE_MS);
  };

  const post = async (body: Uint8Array<ArrayBuffer>) => {
    const timer = setTimeout(close, POST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "X-Channel-Seq": String(++seq) },
        body,
        signal: ended.signal,
      });
      // One that got lost may have arrived: nothing is sent twice, the channel ends.
      if (!response.ok) close();
    } catch {
      close();
    } finally {
      clearTimeout(timer);
    }
  };
  const flush = () => {
    clearTimeout(turn);
    while (isOpen && !ended.signal.aborted && queue.length > 0 && inFlight < connections.limit()) {
      const now = performance.now();
      const wait = inFlight === 0 ? 0 : sentAt + roundTrip / connections.limit() - now;
      // A hidden page's timers are late, but an answer coming in flushes too.
      if (wait > 1) {
        turn = setTimeout(flush, wait);
        return;
      }
      let count = 1;
      let size = queue[0].byteLength;
      while (count < queue.length && size + queue[count].byteLength <= MAX_BATCH_BYTES) size += queue[count++].byteLength;
      inFlight += 1;
      sentAt = now;
      void post(encodeChannelMessages(queue.splice(0, count))).then(() => {
        inFlight -= 1;
        const took = performance.now() - now;
        roundTrip = roundTrip === 0 ? took : roundTrip * 0.8 + took * 0.2;
        flush();
      });
    }
  };

  port.onmessage = ({ data }: MessageEvent) => {
    if (data === "close") close();
    if (!(data instanceof ArrayBuffer) || data.byteLength === 0 || ended.signal.aborted) return;
    if (data.byteLength > WEB_CARD_CHANNEL_MAX_MESSAGE) {
      console.warn(`[pi-web] a web card sent ${data.byteLength} bytes at once: its channel is closed`);
      close();
      return;
    }
    queue.push(new Uint8Array(data));
    // What the card sends in one go goes together.
    queueMicrotask(flush);
  };

  const receive = async () => {
    const response = await fetch(`${url}&holder=${encodeURIComponent(pageId())}`, { cache: "no-store", signal: ended.signal });
    if (!response.ok || !response.body) return;
    const messages = new ChannelMessageReader((message) => port.postMessage(message.buffer, [message.buffer]));
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      heard();
      if (!isOpen) {
        isOpen = true;
        port.postMessage("open");
        flush();
      }
      messages.push(value);
    }
  };
  heard();
  receive().catch(() => {}).finally(close);
  return close;
}
