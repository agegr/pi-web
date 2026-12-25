import { NextResponse } from "next/server";
import { errorMessage } from "@/lib/errors";
import { pageStreamLabel, registerPageStream } from "@/lib/page-stream-registry";
import { getTerminalStream, openTerminalStream, type MultiplexTerminalEvent } from "@/lib/terminal-stream-hub";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Generous enough to absorb simultaneous history replays when restoring many terminals
// on reload, while still disconnecting a truly wedged socket under live output.
const HIGH_WATER_MARK = 4 * 1024 * 1024;
const ESSENTIAL_OVERFLOW_LIMIT = -HIGH_WATER_MARK;
const MAX_BATCH_SIZE = 100;

export async function GET(req: Request) {
  let closeStream: (mode: "close" | "cancel" | "error", reason?: Error) => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let releaseHub: (() => void) | null = null;
      // The Debug panel's connected pages: which page holds this stream (`?holder=`).
      const releasePage = registerPageStream(pageStreamLabel("terminal", req));
      const cleanup = (mode: "close" | "cancel" | "error", reason?: Error) => {
        if (closed) return;
        closed = true;
        releasePage();
        if (heartbeat) clearInterval(heartbeat);
        releaseHub?.();
        req.signal.removeEventListener("abort", abort);
        if (mode === "close") {
          try { controller.close(); } catch { /* already closed */ }
        } else if (mode === "error") {
          try { controller.error(reason ?? new Error("Terminal event stream closed")); } catch { /* already closed */ }
        }
      };
      const abort = () => cleanup("close");
      const send = (event: MultiplexTerminalEvent, options?: { essential?: boolean }): boolean => {
        if (closed) return false;
        try {
          const desired = controller.desiredSize ?? 0;
          const threshold = options?.essential ? ESSENTIAL_OVERFLOW_LIMIT : 0;
          if (desired <= threshold) {
            cleanup("error", new Error("Terminal event stream backpressure"));
            return false;
          }
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          return true;
        } catch {
          cleanup("cancel");
          return false;
        }
      };
      closeStream = cleanup;
      const hub = openTerminalStream(send, (reason) => cleanup("error", reason));
      releaseHub = hub.release;
      try {
        controller.enqueue(encoder.encode(":\n\n"));
      } catch {
        cleanup("cancel");
        return;
      }
      if (!send({ type: "ready", stream: hub.id }, { essential: true })) return;
      req.signal.addEventListener("abort", abort, { once: true });
      if (req.signal.aborted) {
        abort();
        return;
      }
      heartbeat = setInterval(() => {
        try {
          if ((controller.desiredSize ?? 0) <= 0) cleanup("error", new Error("Terminal event stream backpressure"));
          else if (!closed) controller.enqueue(encoder.encode(":\n\n"));
        } catch { cleanup("cancel"); }
      }, 30_000);
    },
    cancel() {
      closeStream("cancel");
    },
  }, { highWaterMark: HIGH_WATER_MARK, size: (chunk) => chunk.byteLength });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

function validOffset(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export async function POST(req: Request) {
  try {
    const body = await req.json() as {
      stream?: unknown;
      subscribe?: unknown;
      unsubscribe?: unknown;
    };
    if (typeof body.stream !== "string" || !body.stream.trim()) {
      return NextResponse.json({ error: "Invalid terminal stream" }, { status: 400 });
    }
    const stream = getTerminalStream(body.stream);
    if (!stream) {
      return NextResponse.json({ error: "Terminal stream not found" }, { status: 404 });
    }
    const unsubscribeIds: string[] = [];
    if (body.unsubscribe !== undefined) {
      if (!Array.isArray(body.unsubscribe) || body.unsubscribe.length > MAX_BATCH_SIZE) {
        return NextResponse.json({ error: "Invalid unsubscribe list" }, { status: 400 });
      }
      for (const item of body.unsubscribe) {
        if (typeof item !== "string" || !item) {
          return NextResponse.json({ error: "Invalid terminal id" }, { status: 400 });
        }
        unsubscribeIds.push(item);
      }
    }
    const subscribeItems: Array<{ id: string; after?: number }> = [];
    if (body.subscribe !== undefined) {
      if (!Array.isArray(body.subscribe) || body.subscribe.length > MAX_BATCH_SIZE) {
        return NextResponse.json({ error: "Invalid subscribe list" }, { status: 400 });
      }
      for (const item of body.subscribe) {
        if (!item || typeof item !== "object" || typeof (item as { id?: unknown }).id !== "string" || !(item as { id: string }).id) {
          return NextResponse.json({ error: "Invalid subscribe entry" }, { status: 400 });
        }
        const rawAfter = (item as { after?: unknown }).after;
        if (rawAfter !== undefined && validOffset(rawAfter) === undefined) {
          return NextResponse.json({ error: "Invalid terminal offset" }, { status: 400 });
        }
        subscribeItems.push({ id: (item as { id: string }).id, after: validOffset(rawAfter) });
      }
    }

    for (const id of unsubscribeIds) stream.unsubscribe(id);
    const subscribed: string[] = [];
    const missing: string[] = [];
    for (const item of subscribeItems) {
      if (stream.subscribe(item.id, item.after)) subscribed.push(item.id);
      else missing.push(item.id);
    }
    return NextResponse.json({ subscribed, missing });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
