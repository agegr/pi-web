import { pageStreamLabel, registerPageStream } from "@/lib/page-stream-registry";
import { subscribeTerminal, type TerminalEvent } from "@/lib/terminal-manager";
import { hasRemoteTerminal, subscribeRemoteTerminal } from "@/lib/remote-terminal-manager";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** An event of one of the stream's terminals; `missing`: the terminal is gone. */
export type TerminalStreamEvent = (TerminalEvent | { type: "missing" }) & { id: string };

/**
 * One stream for all of a page's terminals (`?t=<id>:<offset>`, repeated), so they take one
 * connection of the browser's HTTP/1.1 pool, not one each (#2323). The page reopens it with
 * its current offsets when its set of terminals changes; each terminal replays from its offset.
 */
export async function GET(req: Request) {
  const terminals = new Map<string, number | undefined>();
  for (const value of new URL(req.url).searchParams.getAll("t")) {
    const [id, cursor] = value.split(":");
    if (!id) continue;
    const after = cursor && /^\d+$/.test(cursor) && Number.isSafeInteger(Number(cursor)) ? Number(cursor) : undefined;
    terminals.set(id, after);
  }

  let closeStream: (closeController: boolean) => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      const unsubscribes = new Map<string, () => void>();
      // The Debug panel's connected pages: which page holds this stream (`?holder=`).
      const releasePage = registerPageStream(pageStreamLabel("terminal", req));
      const cleanup = (closeController: boolean) => {
        if (closed) return;
        closed = true;
        releasePage();
        if (heartbeat) clearInterval(heartbeat);
        for (const unsubscribe of unsubscribes.values()) unsubscribe();
        unsubscribes.clear();
        req.signal.removeEventListener("abort", abort);
        if (closeController) {
          try { controller.close(); } catch { /* already closed */ }
        }
      };
      const abort = () => cleanup(true);
      const send = (event: TerminalStreamEvent) => {
        if (closed) return;
        try {
          if ((controller.desiredSize ?? 0) <= 0) {
            cleanup(true);
            return;
          }
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          if (event.type === "exit" || event.type === "closed") {
            unsubscribes.get(event.id)?.();
            unsubscribes.delete(event.id);
          }
        } catch {
          cleanup(false);
        }
      };
      closeStream = cleanup;
      controller.enqueue(encoder.encode(":\n\n"));
      for (const [id, after] of terminals) {
        const subscription = (hasRemoteTerminal(id) ? subscribeRemoteTerminal : subscribeTerminal)(id, (event) => send({ ...event, id }), after);
        if (!subscription) {
          send({ type: "missing", id });
          continue;
        }
        unsubscribes.set(id, subscription.unsubscribe);
        send({ ...subscription.output, id });
        if (subscription.exited) send({ type: "exit", exitCode: subscription.exitCode ?? 0, id });
      }
      if (closed) return;
      req.signal.addEventListener("abort", abort, { once: true });
      if (req.signal.aborted) {
        abort();
        return;
      }
      heartbeat = setInterval(() => {
        try {
          if ((controller.desiredSize ?? 0) <= 0) cleanup(true);
          else if (!closed) controller.enqueue(encoder.encode(":\n\n"));
        } catch { cleanup(false); }
      }, 30_000);
    },
    cancel() {
      closeStream(false);
    },
    // Per terminal, room for its replayed history (128 Ki characters, more in bytes) and live output.
  }, { highWaterMark: 512 * 1024 * Math.max(1, terminals.size), size: (chunk) => chunk.byteLength });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
