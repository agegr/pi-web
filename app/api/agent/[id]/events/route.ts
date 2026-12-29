import { createAgentEventStream } from "@/lib/agent-event-stream";
import { resolveSessionPath } from "@/lib/session-reader";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { wasSessionDeleted } from "@/lib/session-delete";
import type { AgentWireEvent } from "@/lib/agent-events";
import { isValidLivenessHolder } from "@/lib/session-liveness";
import { describeStreamClient } from "@/lib/stream-client";

export const dynamic = "force-dynamic";

// GET /api/agent/[id]/events?holder=<page id> - SSE stream of agent events. The holder, the
// request's reported address and its browser label only label the stream for the debug panel: the
// page's lease renewals keep the session alive, never the stream (#1283). &outputDeltas=1: a running
// tool's output comes as its changes (lib/tool-output-delta.ts). &deferImages=1: a message's
// images come without their data (lib/live-images.ts).
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (req.signal.aborted) return new Response(null, { status: 204 });
  const query = new URL(req.url).searchParams;
  const holderParam = query.get("holder");
  const holder = isValidLivenessHolder(holderParam) ? holderParam : null;

  // Fast path: already-running session
  const session = getRpcSession(id);
  let sessionPromise;
  if (session?.isAlive()) {
    sessionPromise = Promise.resolve(session);
  } else {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      if (!wasSessionDeleted(id)) return new Response("Session not found", { status: 404 });
      // A page still on a session deleted elsewhere leaves it, as after ctx.shutdown(); a 404 only made it retry.
      const ended: AgentWireEvent = { type: "session_ended", sessionId: id };
      return new Response(`data: ${JSON.stringify(ended)}\n\n`, { headers: SSE_HEADERS });
    }
    if (req.signal.aborted) return new Response(null, { status: 204 });
    sessionPromise = startRpcSession(id, filePath, undefined).then((result) => result.session);
  }

  const outputDeltas = query.get("outputDeltas") === "1";
  const stream = createAgentEventStream(req, id, sessionPromise, { holder, ...describeStreamClient(req.headers) }, { outputDeltas, deferImages: query.get("deferImages") === "1" });

  return new Response(stream, { headers: SSE_HEADERS });
}

// No `no-transform`: Next gzips the stream and flushes after every event (docs/agents/sessions.md).
const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};
