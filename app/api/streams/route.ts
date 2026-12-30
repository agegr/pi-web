import { NextRequest, NextResponse } from "next/server";
import { GET as agentEvents } from "@/app/api/agent/[id]/events/route";
import { GET as file } from "@/app/api/files/[...path]/route";
import { GET as pushEvents } from "@/app/api/push/events/route";
import { GET as terminalEvents } from "@/app/api/terminal/events/route";
import { getStreamHub, openStreamHub } from "@/lib/stream-hub";
import { parseStreamHubChanges, STREAM_HUB_ID, type StreamHubChanges } from "@/lib/stream-hub-wire";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// All of a browser's event streams on one connection (lib/stream-hub-wire.ts): over HTTP/1.1 a
// browser opens six per host for all its tabs.
//
// POST  /api/streams?id=<hub>  { open }         answers with the stream
// PATCH /api/streams?id=<hub>  { open, close }  changes what that stream carries

/** The stream's own route answers, with this request's headers and so its access checks. */
async function answer(url: string, request: NextRequest, signal: AbortSignal): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.delete("content-type");
  const inner = new NextRequest(new URL(url, request.nextUrl.origin), { headers, signal });
  const segments = inner.nextUrl.pathname.split("/").slice(1).map(decodeURIComponent);
  const [api, area, ...rest] = segments;
  if (api === "api" && area === "agent" && rest.length === 2 && rest[1] === "events") {
    return agentEvents(inner, { params: Promise.resolve({ id: rest[0] }) });
  }
  if (api === "api" && area === "terminal" && rest.length === 1 && rest[0] === "events") return terminalEvents(inner);
  if (api === "api" && area === "push" && rest.length === 1 && rest[0] === "events") return pushEvents(inner);
  if (api === "api" && area === "files" && inner.nextUrl.searchParams.get("type") === "watch") {
    return file(inner, { params: Promise.resolve({ path: rest }) });
  }
  return new Response(null, { status: 404 });
}

const refusal = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

async function readChanges(request: NextRequest): Promise<{ id: string; changes: Required<StreamHubChanges> } | null> {
  const id = request.nextUrl.searchParams.get("id") ?? "";
  const changes = parseStreamHubChanges(await request.json().catch(() => null));
  return STREAM_HUB_ID.test(id) && changes ? { id, changes } : null;
}

export async function POST(request: NextRequest) {
  const read = await readChanges(request);
  if (!read) return refusal("Invalid streams", 400);
  const hub = openStreamHub(read.id, request.signal);
  if (!hub) return refusal("These streams are open already", 409);
  for (const { channel, url } of read.changes.open) void hub.open(channel, (signal) => answer(url, request, signal));
  return new Response(hub.stream, {
    // No `no-transform`: Next gzips the stream and flushes after every event (docs/agents/sessions.md).
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}

export async function PATCH(request: NextRequest) {
  const read = await readChanges(request);
  if (!read) return refusal("Invalid streams", 400);
  const hub = getStreamHub(read.id);
  if (!hub) return refusal("These streams are closed", 404);
  for (const channel of read.changes.close) hub.close(channel);
  for (const { channel, url } of read.changes.open) void hub.open(channel, (signal) => answer(url, request, signal));
  hub.heard();
  return new Response(null, { status: 204 });
}
