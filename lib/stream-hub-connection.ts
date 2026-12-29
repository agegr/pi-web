import { STREAM_HUB_HEARTBEAT_MS, type StreamHubChanges } from "./stream-hub-wire";

/** What one stream tells the page that opened it. */
export type StreamHubMessage =
  | { kind: "open" }
  | { kind: "message"; type: string; data: string }
  /**
   * The stream is over, for whatever reason: nothing here opens it again. `refused`: whatever
   * answers there does not take `/api/streams` (a proxy, an older server), so another try is no use.
   */
  | { kind: "close"; refused?: boolean };

/** Nothing for this long, heartbeats included: the connection is gone, whatever the browser thinks. */
const SILENCE_MS = STREAM_HUB_HEARTBEAT_MS * 2.5;
/** The server writes something before it answers a change, so silence this long after one says the same. */
const CHANGE_SILENCE_MS = 5_000;
/**
 * No answer to a change for this long, more than one heartbeat: what the stream itself did meanwhile
 * says whether the connection is gone or only the change waits, behind requests that take the
 * browser's other connections. Then the change alone is sent again.
 */
const CHANGE_TIMEOUT_MS = STREAM_HUB_HEARTBEAT_MS + 5_000;
const CHECK_MS = 5_000;
/** A page that switches sessions closes one stream just before it opens the next: the connection waits for it, */
const IDLE_MS = 5_000;
/** and so does the close, which then goes with the open instead of holding it up. */
const CLOSE_DELAY_MS = 200;

/**
 * Whether an error answer refuses the request itself. A 401 is a sign-in that ended, a 5xx a server
 * that is away, and a 404 to a change a connection the server has closed: those pass.
 */
const isRefusal = (method: "POST" | "PATCH", status: number) => (
  status >= 400 && status < 500 && status !== 401 && status !== 409 && !(method === "PATCH" && status === 404)
);

const randomId = () => (
  // randomUUID() exists only on a secure page, which plain HTTP on a local network is not.
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")
);

/** Cuts an SSE text that comes in any pieces into its blocks. */
export class SseBlockReader {
  private parts: string[] = [];
  private readonly take: (block: string) => void;

  constructor(take: (block: string) => void) {
    this.take = take;
  }

  push(text: string): void {
    // A long block comes in many pieces: they are joined once, at its end.
    if (!text.includes("\n\n") && !(text.startsWith("\n") && this.parts.at(-1)?.endsWith("\n"))) {
      if (text) this.parts.push(text);
      return;
    }
    const blocks = (this.parts.join("") + text).split("\n\n");
    const rest = blocks.pop();
    this.parts = rest ? [rest] : [];
    for (const block of blocks) this.take(block);
  }
}

/**
 * A browser's one connection for all its event streams (lib/stream-hub-wire.ts), held by the
 * shared worker (lib/stream-hub-worker.ts). It opens with the first stream and closes with the
 * last. When it drops, every stream on it closes, and the pages open theirs again as they do
 * after a connection of their own: nothing is retried here.
 */
export class StreamHubConnection {
  private readonly channels = new Map<number, (message: StreamHubMessage) => void>();
  private connection: { id: string; abort: AbortController; open: boolean } | null = null;
  private changes: Required<StreamHubChanges> = { open: [], close: [] };
  private scheduled = false;
  private closing: ReturnType<typeof setTimeout> | null = null;
  private sending = false;
  private nextChannel = 1;
  private heardAt = 0;
  private checkedAt = 0;
  private check: ReturnType<typeof setInterval> | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;

  /** Opens a stream; the returned function closes it, and no message comes after. */
  open(url: string, take: (message: StreamHubMessage) => void): () => void {
    const channel = this.nextChannel++;
    this.channels.set(channel, take);
    this.changes.open.push({ channel, url });
    this.schedule();
    return () => {
      if (!this.channels.delete(channel)) return;
      const unsent = this.changes.open.findIndex((entry) => entry.channel === channel);
      if (unsent >= 0) this.changes.open.splice(unsent, 1);
      else this.changes.close.push(channel);
      this.settle();
    };
  }

  /** Streams opened together go in one request, with the closes that wait. */
  private schedule(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (this.connection) void this.sendChanges();
      else if (this.channels.size > 0) void this.connect();
    });
  }

  /** After a stream went: what is closed is told, and after the last the connection goes too. */
  private settle(): void {
    this.closing ??= setTimeout(() => {
      this.closing = null;
      void this.sendChanges();
    }, CLOSE_DELAY_MS);
    if (this.channels.size === 0) this.idle ??= setTimeout(() => this.drop(), IDLE_MS);
  }

  private takeChanges(): Required<StreamHubChanges> {
    const changes = this.changes;
    this.changes = { open: [], close: [] };
    return changes;
  }

  /** Changes that got no answer, before what came since. The server takes one it has made already as nothing. */
  private putBack({ open, close }: Required<StreamHubChanges>): void {
    this.changes.open.unshift(...open.filter(({ channel }) => this.channels.has(channel)));
    this.changes.close.unshift(...close);
  }

  private request(method: "POST" | "PATCH", id: string, changes: StreamHubChanges, signal: AbortSignal): Promise<Response> {
    return fetch(`/api/streams?id=${id}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changes),
      cache: "no-store",
      signal,
    });
  }

  private async connect(): Promise<void> {
    const connection = { id: randomId(), abort: new AbortController(), open: false };
    this.connection = connection;
    this.heardAt = this.checkedAt = Date.now();
    this.check = setInterval(() => this.checkSilence(), CHECK_MS);
    let refused = false;
    try {
      const response = await this.request("POST", connection.id, { open: this.takeChanges().open }, connection.abort.signal);
      refused = isRefusal("POST", response.status);
      if (response.ok && response.body) {
        connection.open = true;
        void this.sendChanges();
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const blocks = new SseBlockReader((block) => this.receive(block));
        for (;;) {
          const { done, value } = await reader.read();
          if (done || this.connection !== connection) break;
          this.heardAt = Date.now();
          blocks.push(decoder.decode(value, { stream: true }));
        }
      }
    } catch { /* refused, broken off, or dropped here */ }
    if (this.connection === connection) this.drop(refused);
  }

  /** One request at a time: a close never overtakes its open. */
  private async sendChanges(): Promise<void> {
    const connection = this.connection;
    if (!connection?.open || this.sending || (this.changes.open.length === 0 && this.changes.close.length === 0)) return;
    this.sending = true;
    const changes = this.takeChanges();
    const sentAt = Date.now();
    const request = new AbortController();
    const stop = () => request.abort();
    connection.abort.signal.addEventListener("abort", stop);
    let again = false;
    const timeout = setTimeout(() => {
      again = this.heardAt > sentAt;
      stop();
    }, CHANGE_TIMEOUT_MS);
    try {
      const response = await this.request("PATCH", connection.id, changes, request.signal);
      if (!response.ok && this.connection === connection) this.drop(isRefusal("PATCH", response.status));
      setTimeout(() => {
        if (this.connection === connection && this.heardAt < sentAt) this.drop();
      }, CHANGE_SILENCE_MS);
    } catch {
      if (this.connection === connection) {
        if (again) this.putBack(changes);
        else this.drop();
      }
    } finally {
      clearTimeout(timeout);
      connection.abort.signal.removeEventListener("abort", stop);
      this.sending = false;
    }
    void this.sendChanges();
  }

  private receive(block: string): void {
    let channel = 0;
    let state = "";
    let type = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      const at = line.indexOf(":");
      if (at <= 0) continue;
      const field = line.slice(0, at);
      const value = line.slice(line[at + 1] === " " ? at + 2 : at + 1);
      if (field === "c") channel = Number(value);
      else if (field === "x") state = value;
      else if (field === "event") type = value;
      else if (field === "data") data.push(value);
    }
    const take = this.channels.get(channel);
    if (!take) return;
    if (state === "open") take({ kind: "open" });
    else if (state === "close") {
      this.channels.delete(channel);
      take({ kind: "close" });
      this.settle();
    } else if (data.length > 0) take({ kind: "message", type, data: data.join("\n") });
  }

  private checkSilence(): void {
    const now = Date.now();
    // The timer itself stood still (the machine slept): what waits on the connection comes in first.
    if (now - this.checkedAt > CHECK_MS * 3) this.heardAt = Math.max(this.heardAt, now - SILENCE_MS + CHECK_MS);
    this.checkedAt = now;
    if (now - this.heardAt > SILENCE_MS) this.drop();
  }

  private drop(refused = false): void {
    const connection = this.connection;
    this.connection = null;
    if (this.check) clearInterval(this.check);
    this.check = null;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    connection?.abort.abort();
    // A stream opened while the connection was going is on none: its page opens it again too.
    this.takeChanges();
    const closed = [...this.channels.values()];
    this.channels.clear();
    for (const take of closed) take(refused ? { kind: "close", refused } : { kind: "close" });
  }
}
