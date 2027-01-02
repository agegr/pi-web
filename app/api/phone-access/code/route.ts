import { NextResponse } from "next/server";
import { getPhoneAccess } from "@/lib/phone-access/runtime";

export const dynamic = "force-dynamic";

/** Apart from the status, which is asked for every few seconds: this holds the network's key. */
export async function GET() {
  const code = getPhoneAccess().code();
  return code
    ? NextResponse.json(code, { headers: { "Cache-Control": "no-store" } })
    : NextResponse.json({ error: "Phone access does not run here", reason: "elsewhere" }, { status: 409, headers: { "Cache-Control": "no-store" } });
}
