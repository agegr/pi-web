import { NextResponse } from "next/server";
import { getLiveRpcSession } from "@/lib/rpc-manager";
import { isWebCardToolName, readWebCardModule, recalledWebCards, type WebCard, type WebCardModuleRef } from "@/lib/web-plugins";

export const dynamic = "force-dynamic";

// GET /api/web-plugins?session=<id>&cwd=<cwd>             the session's web cards (ADR 0008)
// GET /api/web-plugins?session=<id>&cwd=<cwd>&tool=<name> one card's module, as the browser runs it
// GET /api/web-plugins?session=<id>&request=<id>          the module a command's open custom request named
// GET /api/web-plugins?session=<id>&responses=1           the live session's static response extensions
//
// A live session answers with its own cards: what its extensions registered for the tools pi
// registered. A session read without a runtime gets the cards its folder's last normal session
// loaded in this process, or none. A command's card exists only while its request is open in a
// live session. Response extensions are read only from a live session's cards, never from the
// folder's recalled cards. Nothing here starts a session, and only a file a loaded extension
// named, inside its tool's or command's own folder, is ever read.
function sessionCards(sessionId: string | null, cwd: string | null): Map<string, WebCard> {
  const live = sessionId ? getLiveRpcSession(sessionId) : undefined;
  if (live) return live.ui.getWebCards();
  return cwd ? recalledWebCards(cwd) : new Map();
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const requestId = url.searchParams.get("request");
  if (requestId !== null) {
    const sessionId = url.searchParams.get("session");
    const live = sessionId ? getLiveRpcSession(sessionId) : undefined;
    const card = live?.ui.getCustomUiCardModule(requestId);
    if (!card) return NextResponse.json({ error: "No card for this request" }, { status: 404 });
    return moduleResponse(card);
  }

  if (url.searchParams.get("responses") === "1") {
    const sessionId = url.searchParams.get("session");
    const live = sessionId ? getLiveRpcSession(sessionId) : undefined;
    if (live) {
      // A session may still be dispatching session_start (which can register its tools and
      // cards). Wait like get_state, stopping early at a blocking dialog.
      const waitForStateRead = (live as unknown as { waitForStateRead?: () => Promise<void> }).waitForStateRead;
      if (typeof waitForStateRead === "function") {
        try {
          await waitForStateRead.call(live);
        } catch {
          // A binding error contributes no extensions; read what is there now.
        }
      }
    }
    return NextResponse.json(
      { responses: live ? live.ui.getResponseExtensions() : [] },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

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
  return moduleResponse(card);
}

function moduleResponse(card: WebCardModuleRef): Response {
  const loaded = readWebCardModule(card);
  if (!loaded.ok) return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  return new Response(loaded.code, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      // Opened directly, the module is text in a sandbox, never a script of this origin.
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Card-Version": loaded.version,
    },
  });
}
