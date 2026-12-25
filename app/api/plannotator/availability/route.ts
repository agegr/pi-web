import { NextResponse } from "next/server";
import { isPlannotatorConfigured } from "@/lib/plannotator-availability";

export const dynamic = "force-dynamic";

// GET /api/plannotator/availability?cwd=<folder> - Whether the pi settings for a folder
// configure the Plannotator plan-mode package. Reads settings only; never starts a session.
export async function GET(req: Request) {
  const cwd = new URL(req.url).searchParams.get("cwd") || process.cwd();
  let available = false;
  try {
    available = isPlannotatorConfigured(cwd);
  } catch {
    available = false;
  }
  return NextResponse.json({ available }, { headers: { "Cache-Control": "no-store" } });
}
