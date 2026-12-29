import { NextResponse } from "next/server";
import { getLiveRpcSession } from "@/lib/rpc-manager";
import { WEB_CARD_CHANNEL_ID, WEB_CARD_CHANNEL_MAX_BODY } from "@/lib/web-card-channel";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// A command card's binary channel to its extension (ADR 0008, lib/web-card-channel.ts), for one
// open request of a live session. Nothing here starts a session, and only a request whose
// extension asked for a channel has one.
//
// GET  /api/web-plugins/channel?session=&request=&channel=<id>   opens it: what goes down to the page
// POST the same address, X-Channel-Seq: <n>                      what the page sends, in the order of n

function channelOf(request: Request) {
  const { searchParams } = new URL(request.url);
  const [session, requestId, id] = ["session", "request", "channel"].map((name) => searchParams.get(name));
  if (!session || !requestId || !id || !WEB_CARD_CHANNEL_ID.test(id)) return null;
  return { ui: getLiveRpcSession(session)?.ui, requestId, id };
}

const refusal = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  const channel = channelOf(request);
  if (!channel) return refusal("Invalid channel", 400);
  const stream = channel.ui?.connectCardChannel(channel.requestId, channel.id, request.signal);
  if (!stream) return refusal("No channel for this request", 404);
  return new Response(stream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(request: Request) {
  const channel = channelOf(request);
  const seq = Number(request.headers.get("x-channel-seq"));
  if (!channel || !Number.isSafeInteger(seq) || seq < 1) return refusal("Invalid channel message", 400);
  if (Number(request.headers.get("content-length")) > WEB_CARD_CHANNEL_MAX_BODY) return refusal("Channel message is too large", 413);
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > WEB_CARD_CHANNEL_MAX_BODY) return refusal("Channel message is too large", 413);
  const taken = await (channel.ui?.takeCardChannelInput(channel.requestId, channel.id, seq, body) ?? "gone");
  if (taken === "taken") return new Response(null, { status: 204 });
  return taken === "gone" ? refusal("The channel is closed", 404) : refusal("A channel message was lost on the way", 409);
}
