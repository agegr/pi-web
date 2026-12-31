import { getLocalePlugin } from "@/lib/i18n/registry";
import type { NotificationKind } from "@/lib/notification-preferences";
import { pageStreamLabel, registerPageStream } from "@/lib/page-stream-registry";
import { subscribePush, type PushFeedItem, type PushPayload } from "@/lib/push-feed";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The first event has only `at`: where the page goes on from when nothing came before the stream dropped. */
export type PushStreamEvent = { at: number } | ({ at: number; kind: NotificationKind } & PushPayload);

const HEARTBEAT_MS = 30_000;

// GET /api/push/events?locale=<id>&after=<at> - every session's notifications, as they are pushed.
// The page shows them by its own switches; `after` is the last one it got.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const locale = getLocalePlugin(searchParams.get("locale") ?? "en")?.id ?? "en";
  const afterParam = searchParams.get("after");
  const after = afterParam && /^\d+$/.test(afterParam) ? Number(afterParam) : null;

  let closeStream: (closeController: boolean) => void = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      const releasePage = registerPageStream(pageStreamLabel("notifications", req), (error) => {
        controller.error(error);
        closeStream(false);
      });
      const write = (text: string) => {
        if (closed) return;
        // A page that reads nothing for this long is gone, or reconnects and gets what it missed.
        if ((controller.desiredSize ?? 0) <= 0) closeStream(true);
        else controller.enqueue(encoder.encode(text));
      };
      const send = (event: PushStreamEvent) => write(`data: ${JSON.stringify(event)}\n\n`);
      const sendItem = ({ at, kind, payloadFor }: PushFeedItem) => send({ at, kind, ...payloadFor(locale) });
      const subscription = subscribePush(sendItem, after);
      const heartbeat = setInterval(() => write(":\n\n"), HEARTBEAT_MS);
      const abort = () => closeStream(true);
      closeStream = (closeController) => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        subscription.unsubscribe();
        releasePage();
        req.signal.removeEventListener("abort", abort);
        if (closeController) {
          try { controller.close(); } catch { /* already closed */ }
        }
      };
      if (subscription.missed.length) subscription.missed.forEach(sendItem);
      else send({ at: subscription.at });
      req.signal.addEventListener("abort", abort, { once: true });
      if (req.signal.aborted) abort();
    },
    cancel() {
      closeStream(false);
    },
  }, { highWaterMark: 256 * 1024, size: (chunk) => chunk.byteLength });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
