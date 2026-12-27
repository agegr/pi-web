import { NextResponse } from "next/server";
import type { SkillAudit } from "@/lib/api-types";

export const dynamic = "force-dynamic";

const SKILLS_API_BASE = process.env.SKILLS_API_URL || "https://skills.sh";

function auditPath(id: string): string | null {
  const segments = id.split("/");
  if (segments.length < 2 || segments.some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
    return null;
  }
  return segments.map(encodeURIComponent).join("/");
}

// POST /api/skills/audit  body: { id: "owner/repo/skill" }
export async function POST(req: Request) {
  try {
    const { id } = await req.json() as { id?: unknown };
    if (typeof id !== "string") return NextResponse.json({ error: "id required" }, { status: 400 });
    const path = auditPath(id.trim());
    if (!path) return NextResponse.json({ error: "Invalid skill id" }, { status: 400 });

    const res = await fetch(`${SKILLS_API_BASE}/api/v1/skills/audit/${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      return NextResponse.json({ error: `Fetch fail: ${res.status}` }, { status: res.status });
    }
    const data = await res.json() as { audits?: SkillAudit[] };
    return NextResponse.json({ audits: Array.isArray(data.audits) ? data.audits : [] });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: `Fetch fail: ${message}` }, { status: 502 });
  }
}
