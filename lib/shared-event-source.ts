import { PAGE_ALIVE_MS, PAGE_TAKEN_CHARS } from "./stream-hub-wire";
import type { StreamHubPageMessage, StreamHubWorkerMessage } from "./stream-hub-worker";

/**
 * An `EventSource` whose connection the browser's tabs share (docs/agents/sessions.md, "One
 * connection for a browser's event streams"). Two things differ: a stream that ends or drops is
 * closed (`error`, `readyState` 2) and never opens again by itself, which every caller handles
 * already, since a browser gives up an `EventSource` the same way after an HTTP error; and `open`
 * may come without a listener.
 *
 * Without shared workers (some browsers on Android), or when the worker does not start, it is a plain
 * `EventSource` behind the same face.
 */

export type EventStream = Pick<EventSource, "readyState" | "onopen" | "onmessage" | "onerror" | "close" | "addEventListener">;

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;
/** The worker's script is one small file of the page's own build. */
const HELLO_TIMEOUT_MS = 5_000;
/** After it was not to be had: the next stream opened later than this asks again. */
const RETRY_MS = 60_000;

class SharedEventSource extends EventTarget {
  readyState: number = CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private readonly url: string;
  private readonly types = new Set<string>(["open", "message", "error"]);
  private plain: EventSource | null = null;
  private readonly onClose: () => void;

  constructor(url: string, onClose: () => void) {
    super();
    this.url = url;
    this.onClose = onClose;
  }

  addEventListener(...args: Parameters<EventTarget["addEventListener"]>): void {
    super.addEventListener(...args);
    const [type] = args;
    if (this.types.has(type)) return;
    this.types.add(type);
    if (this.plain) this.forward(this.plain, type);
  }

  close(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.plain?.close();
    this.plain = null;
    this.onClose();
  }

  opened(): void {
    this.readyState = OPEN;
    this.emit(new Event("open"));
  }

  ended(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.emit(new Event("error"));
  }

  emit(event: Event): void {
    if (event.type === "open") this.onopen?.(event);
    else if (event.type === "message") this.onmessage?.(event as MessageEvent);
    else if (event.type === "error") this.onerror?.(event);
    this.dispatchEvent(event);
  }

  /** The worker is not to be had: from here on this is the browser's own. */
  usePlain(): void {
    if (this.readyState === CLOSED) return;
    this.plain = new EventSource(this.url);
    for (const type of this.types) this.forward(this.plain, type);
  }

  private forward(source: EventSource, type: string): void {
    source.addEventListener(type, (event) => {
      if (this.plain !== source) return;
      this.readyState = source.readyState;
      this.emit(event instanceof MessageEvent ? new MessageEvent(type, { data: event.data }) : new Event(type));
    });
  }
}

class SharedStreams {
  private readonly sources = new Map<number, SharedEventSource>();
  /** Open when the page went into the browser's page cache; the worker has let them go. */
  private asleep: SharedEventSource[] = [];
  private port: MessagePort | null = null;
  private nextStream = 1;
  /** `null`: the worker has yet to answer. */
  private works: boolean | null = null;
  private failedAt = 0;
  private taken = 0;
  /** The worker has yet to answer the last "alive". */
  private asked = false;

  constructor() {
    window.addEventListener("pagehide", () => {
      if (!this.port) return;
      this.asleep.push(...this.takeSources());
      this.hangUp();
    });
    // Only those: another listener may have opened new ones already.
    window.addEventListener("pageshow", () => {
      for (const source of this.asleep.splice(0)) source.ended();
    });
    setInterval(() => {
      if (!this.port || this.works === null) return;
      if (this.asked) {
        this.lost();
        return;
      }
      this.asked = true;
      this.say("alive");
    }, PAGE_ALIVE_MS);
  }

  /** Whether streams share the one connection now, for the Debug panel. */
  get shared(): boolean {
    return this.works === true;
  }

  open(url: string): SharedEventSource {
    const stream = this.nextStream++;
    const source = new SharedEventSource(url, () => {
      if (this.sources.delete(stream)) this.say({ close: stream });
    });
    if (this.works === false && Date.now() - this.failedAt < RETRY_MS) {
      source.usePlain();
      return source;
    }
    this.sources.set(stream, source);
    if (!this.port) this.connect();
    this.say({ open: stream, url });
    return source;
  }

  private say(message: StreamHubPageMessage): void {
    this.port?.postMessage(message);
  }

  private connect(): void {
    this.works = null;
    try {
      const worker = new SharedWorker(new URL("./stream-hub-worker.ts", import.meta.url), { name: "pi-web-streams" });
      const { port } = worker;
      this.port = port;
      const timeout = setTimeout(() => this.giveUp(port), HELLO_TIMEOUT_MS);
      worker.onerror = () => this.giveUp(port);
      port.onmessage = ({ data }: MessageEvent<StreamHubWorkerMessage>) => {
        if (this.port !== port) return;
        this.asked = false;
        if (data === "hello") {
          clearTimeout(timeout);
          this.works = true;
        } else if (data !== "alive") this.receive(data);
      };
      // Said by newer browsers only.
      port.addEventListener("close", () => { if (this.port === port && this.works) this.lost(); });
    } catch {
      this.giveUp(this.port);
    }
  }

  private receive(message: Exclude<StreamHubWorkerMessage, string>): void {
    if (message.kind === "message") {
      this.taken += message.data.length;
      if (this.taken >= PAGE_TAKEN_CHARS) {
        this.say({ taken: this.taken });
        this.taken = 0;
      }
    } else if (message.kind === "close" && message.refused) {
      // They ended for good; what their owners open next is the browser's own.
      this.fail();
      for (const source of this.takeSources()) source.ended();
      return;
    }
    const source = this.sources.get(message.stream);
    if (!source) return;
    if (message.kind === "open") source.opened();
    else if (message.kind === "message") source.emit(new MessageEvent(message.type, { data: message.data }));
    else {
      this.sources.delete(message.stream);
      source.ended();
    }
  }

  private takeSources(): SharedEventSource[] {
    const sources = [...this.sources.values()];
    this.sources.clear();
    return sources;
  }

  private hangUp(): void {
    this.say("bye");
    this.port = null;
    this.taken = 0;
    this.asked = false;
  }

  /** The worker died under its pages (a crash, a phone short of memory): the streams opened next start another. */
  private lost(): void {
    this.hangUp();
    for (const source of this.takeSources()) source.ended();
  }

  private fail(): void {
    this.hangUp();
    this.works = false;
    this.failedAt = Date.now();
  }

  /** The worker did not start: the streams that wait for it go on by themselves. */
  private giveUp(port: MessagePort | null): void {
    if (this.port !== port || this.works !== null) return;
    this.fail();
    for (const source of this.takeSources()) source.usePlain();
  }
}

let streams: SharedStreams | null = null;

/** Opens an event stream of pi-web's own routes that `/api/streams` carries (app/api/streams/route.ts). */
export function openEventStream(url: string): EventStream {
  if (typeof SharedWorker === "undefined") return new EventSource(url);
  streams ??= new SharedStreams();
  return streams.open(url) as unknown as EventStream;
}

/** Whether this page's streams share one connection with the browser's other tabs. */
export function eventStreamsAreShared(): boolean {
  return streams?.shared ?? false;
}
