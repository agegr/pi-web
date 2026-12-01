import { NextResponse } from "next/server";
import { getLiveRpcSession } from "@/lib/rpc-manager";
import { isWebCardToolName, readWebCardModule, recalledWebCards, type WebCard } from "@/lib/web-plugins";

export const dynamic = "force-dynamic";

// GET /api/web-plugins?session=<id>&cwd=<cwd>             the session's web cards (ADR 0008)
// GET /api/web-plugins?session=<id>&cwd=<cwd>&tool=<name> one card's module, as the browser runs it
//
// A live session answers with its own cards: what its extensions registered for the tools pi
// registered. A session read without a runtime gets the cards its folder's last normal session
// loaded in this process, or none. Nothing here starts a session, and only a file a loaded
// extension registered, inside its tool's own folder, is ever read.
function sessionCards(sessionId: string | null, cwd: string | null): Map<string, WebCard> {
  const live = sessionId ? getLiveRpcSession(sessionId) : undefined;
  if (live) return live.getWebCards();
  return cwd ? recalledWebCards(cwd) : new Map();
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const cards = sessionCards(url.searchParams.get("session"), url.searchParams.get("cwd"));
  const tool = url.searchParams.get("tool");

  if (tool === null) {
    return NextResponse.json(
      { cards: Array.from(cards.keys()).sort() },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const card = isWebCardToolName(tool) ? cards.get(tool) : undefined;
  if (!card) return NextResponse.json({ error: "No card for this tool" }, { status: 404 });
  const loaded = readWebCardModule(card);
  if (!loaded.ok) return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  return new Response(loaded.code, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      // Opened directly, the module is text in a sandbox, never a script of this origin.
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Card-Version": loaded.version,
    },
  });
}
