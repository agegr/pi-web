import { NextResponse } from "next/server";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { executeRelocation, SessionRelocateError } from "@/lib/session-relocate";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function refusal(status: number, code: string, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, code, ...extra }, { status, headers: NO_STORE });
}

// POST /api/sessions/relocate
// body: { selector, cwd, rootSessionIds, includeNote? } -> RelocationResult
export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) return refusal(403, "request-denied", "Untrusted API request");
  if (!hasJsonContentType(req)) return refusal(415, "request-denied", "Content-Type must be application/json");
  try {
    const body = await req.json().catch(() => null) as {
      selector?: unknown;
      cwd?: unknown;
      rootSessionIds?: unknown;
      includeNote?: unknown;
    } | null;
    if (!body || typeof body !== "object") return refusal(400, "invalid-request", "Request body must be JSON");
    const result = await executeRelocation({
      selector: body.selector,
      cwd: body.cwd,
      rootSessionIds: body.rootSessionIds,
      includeNote: body.includeNote,
    });
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof SessionRelocateError) {
      return refusal(error.status, error.code, error.message, {
        ...(error.extra.plan ? { plan: error.extra.plan } : {}),
        ...(error.extra.runningIds ? { runningIds: error.extra.runningIds } : {}),
      });
    }
    return refusal(500, "failed", errorMessage(error));
  }
}
