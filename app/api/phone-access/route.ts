import { NextResponse } from "next/server";
import { cancelEasyTierDownload, downloadEasyTier } from "@/lib/phone-access/easytier";
import { getPhoneAccess, PhoneAccessError } from "@/lib/phone-access/runtime";
import { hasJsonContentType } from "@/lib/request-security";

export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };

const answer = async () => NextResponse.json(await getPhoneAccess().status(), { headers: HEADERS });

const refuse = (status: number, reason: string, error: string) => NextResponse.json({ error, reason }, { status, headers: HEADERS });

export const GET = answer;

export async function POST(request: Request) {
  if (!hasJsonContentType(request)) return refuse(415, "invalid-request", "Content-Type must be application/json");
  const body = await request.json().catch(() => null) as { action?: unknown; nodes?: unknown } | null;
  const phone = getPhoneAccess();
  try {
    switch (body?.action) {
      case "enable": await phone.enable(); break;
      case "disable": await phone.disable(); break;
      case "new-key": await phone.newKey(); break;
      case "nodes": await phone.changeNodes(String(body.nodes ?? "")); break;
      case "download": void downloadEasyTier(); break;
      case "cancel-download": cancelEasyTierDownload(); break;
      default: return refuse(400, "invalid-request", "Unknown action");
    }
  } catch (error) {
    if (!(error instanceof PhoneAccessError) && !(error as PhoneAccessError).reason) throw error;
    const { reason, message } = error as PhoneAccessError;
    return refuse(reason === "bad-nodes" ? 400 : reason === "failed" ? 500 : 409, reason, message);
  }
  return answer();
}
