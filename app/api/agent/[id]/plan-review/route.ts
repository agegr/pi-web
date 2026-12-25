import { NextResponse } from "next/server";
import { getRpcSession } from "@/lib/rpc-manager";
import { errorMessage, httpErrorStatus, refusal } from "@/lib/errors";
import { normalizePlanDecision } from "@/lib/plannotator-host";

export const dynamic = "force-dynamic";

// GET /api/agent/[id]/plan-review - The open Plannotator plan review and its plan.
// Only reads: a session with no live wrapper has no review here (its plugin review
// ended with the runtime), and this route never wakes or starts one.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const session = getRpcSession(id);
    if (!session?.isAlive() || !session.plannotator) {
      return NextResponse.json({ success: true, data: { open: false } }, { headers: NO_STORE });
    }
    const review = await session.plannotator.loadReview();
    return NextResponse.json(
      { success: true, data: review ? { open: true, ...review } : { open: false } },
      { headers: NO_STORE },
    );
  } catch (error) {
    return NextResponse.json(
      { error: errorMessage(error) },
      { status: httpErrorStatus(error), headers: NO_STORE },
    );
  }
}

// POST /api/agent/[id]/plan-review - Approve or deny the open plan review through the
// plugin's own review server. The session is the one that holds the review: a session
// without a live wrapper can no longer decide it.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    const body: unknown = await req.json().catch(() => {
      throw refusal("Request body must be JSON", 400);
    });
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw refusal("Request body must be a JSON object", 400);
    }
    const { decision, feedback, planRevision } = body as Record<string, unknown>;
    const normalized = normalizePlanDecision(decision, { feedback, planRevision });
    const session = getRpcSession(id);
    if (!session?.isAlive()) throw refusal("Session not found", 404);
    if (!session.plannotator) throw refusal("Plan review is not available in this session", 409);
    await session.plannotator.decide(normalized.decision, {
      ...(normalized.feedback !== undefined ? { feedback: normalized.feedback } : {}),
      ...(normalized.planRevision !== undefined ? { planRevision: normalized.planRevision } : {}),
    });
    return NextResponse.json({ success: true, data: { ok: true } }, { headers: NO_STORE });
  } catch (error) {
    const fields = error as { code?: unknown; planRevision?: unknown } | null | undefined;
    return NextResponse.json(
      {
        error: errorMessage(error),
        ...(typeof fields?.code === "string" ? { code: fields.code } : {}),
        ...(typeof fields?.planRevision === "number" ? { planRevision: fields.planRevision } : {}),
      },
      { status: httpErrorStatus(error) },
    );
  }
}

const NO_STORE = { "Cache-Control": "no-store" };
