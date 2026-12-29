import { StreamHubConnection, type StreamHubMessage } from "./stream-hub-connection";
import { PAGE_ALIVE_MS, PAGE_BACKLOG_LIMIT_CHARS } from "./stream-hub-wire";

/**
 * The shared worker that holds the browser's one connection for the event streams of all its
 * tabs. It lives as long as a tab does. The page's end is lib/shared-event-source.ts.
 */

export type StreamHubPageMessage =
  | { open: number; url: string }
  | { close: number }
  /** So much of what the streams said has been read. */
  | { taken: number }
  | "alive"
  | "bye";
export type StreamHubWorkerMessage =
  | "hello"
  /** The answer to the page's own. */
  | "alive"
  | ({ stream: number } & StreamHubMessage);

/** Nothing tells the worker that a tab crashed: one this silent has, or the browser froze it. */
const PAGE_SILENCE_MS = 210_000;

const hub = new StreamHubConnection();

function serve(port: MessagePort): void {
  const streams = new Map<number, () => void>();
  let heardAt = Date.now();
  const say = (message: StreamHubWorkerMessage) => port.postMessage(message);
  // What was posted and not read yet: a port holds any amount, and nothing here slows the server down.
  let owed = 0;
  let sweep: ReturnType<typeof setInterval> | undefined;
  const letGo = () => {
    clearInterval(sweep);
    sweep = undefined;
    for (const close of streams.values()) close();
    streams.clear();
  };
  /** The page opens them again once it reads this. */
  const cutOff = () => {
    for (const stream of streams.keys()) say({ stream, kind: "close" });
    letGo();
  };
  const checkPage = () => {
    if (Date.now() - heardAt > PAGE_SILENCE_MS) cutOff();
  };
  port.onmessage = ({ data }: MessageEvent<StreamHubPageMessage>) => {
    heardAt = Date.now();
    if (data === "alive") {
      say("alive");
    } else if (data === "bye") {
      letGo();
      port.close();
    } else if ("url" in data) {
      sweep ??= setInterval(checkPage, PAGE_ALIVE_MS);
      const stream = data.open;
      streams.set(stream, hub.open(data.url, (message) => {
        if (message.kind === "close") streams.delete(stream);
        say({ stream, ...message });
        if (message.kind !== "message") return;
        owed += message.data.length;
        // As the routes do with a client this far behind (lib/agent-event-stream.ts).
        if (owed > PAGE_BACKLOG_LIMIT_CHARS) cutOff();
      }));
    } else if ("taken" in data) {
      owed -= data.taken;
    } else {
      streams.get(data.close)?.();
      streams.delete(data.close);
    }
  };
  say("hello");
}

(self as unknown as { onconnect: (event: MessageEvent) => void }).onconnect = (event) => serve(event.ports[0]);
