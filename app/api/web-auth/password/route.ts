import { NextRequest, NextResponse } from "next/server";
import { isLoopbackBind } from "@/lib/bind-address";
import { isPhoneAccessEnabled } from "@/lib/phone-access/network";
import { WEB_PASSWORD_MIN_LENGTH } from "@/lib/phone-access/types";
import { hasJsonContentType } from "@/lib/request-security";
import { isSecureRequest, webSessionCookie } from "@/lib/web-auth";
import { checkWebPassword, currentWebPassword, removeWebPassword, saveWebPassword } from "@/lib/web-password";

// The password that Settings keeps. proxy.ts asks for the present one first, if
// there is one; the present one is not asked for again here, since whoever is
// signed in can run commands, `pi-web set-password` included.

export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store" };

function refuse(status: number, reason: string, error: string) {
  return NextResponse.json({ error, reason }, { status, headers: HEADERS });
}

const setByEnvironment = () => refuse(409, "environment", "PI_WEB_PASSWORD sets the password");

export async function PUT(request: NextRequest) {
  if (!hasJsonContentType(request)) return refuse(415, "invalid-request", "Content-Type must be application/json");
  const body = await request.json().catch(() => null) as { password?: unknown } | null;
  if (typeof body?.password !== "string") return refuse(400, "invalid-request", "password is required");
  if (currentWebPassword()?.source === "environment") return setByEnvironment();
  const problem = checkWebPassword(body.password);
  if (problem) return refuse(400, body.password.length < WEB_PASSWORD_MIN_LENGTH ? "too-short" : "invalid-request", problem);

  saveWebPassword(body.password);
  // Every other browser and phone signs in again; this one just did.
  const response = NextResponse.json({ ok: true }, { headers: HEADERS });
  response.cookies.set(webSessionCookie(body.password, isSecureRequest(request)));
  return response;
}

export async function DELETE() {
  if (currentWebPassword()?.source === "environment") return setByEnvironment();
  if (isPhoneAccessEnabled()) return refuse(409, "phone-access", "Phone access needs the password");
  if (!isLoopbackBind()) return refuse(409, "network", "Pi Web is open to other devices");
  removeWebPassword();
  return NextResponse.json({ ok: true }, { headers: HEADERS });
}
