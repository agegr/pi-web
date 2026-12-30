import { NextResponse } from "next/server";
import {
  connectRemote,
  disconnectRemote,
  getRemoteState,
  getRemoteStateWithStatus,
  RemoteError,
  setRemoteCwd,
} from "@/lib/remote-connection";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const sessionId = new URL(request.url).searchParams.get("sessionId");
  return NextResponse.json(await getRemoteStateWithStatus(sessionId));
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as {
      sessionId?: unknown;
      action?: unknown;
      command?: unknown;
      username?: unknown;
      host?: unknown;
      cwd?: unknown;
      password?: unknown;
      passphrase?: unknown;
    };
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
    if (!sessionId) return NextResponse.json({ error: "sessionId required" }, { status: 400 });
    const action = typeof body.action === "string" ? body.action : "";
    if (action === "status") return NextResponse.json(await getRemoteStateWithStatus(sessionId));
    if (action === "connect" || action === "reconnect") {
      let command = typeof body.command === "string" ? body.command.trim() : "";
      const username = typeof body.username === "string" ? body.username.trim() : "";
      const host = typeof body.host === "string" ? body.host.trim() : "";
      const existing = await getRemoteState(sessionId);
      if (!command && username && host) {
        if (/\s/.test(username) || /\s/.test(host)) return NextResponse.json({ error: "Invalid username or host" }, { status: 400 });
        command = existing?.username === username && existing?.host === host && existing.command
          ? existing.command
          : `ssh ${username}@${host}`;
      }
      if (!command && action === "reconnect") command = existing?.command ?? "";
      if (!command && existing?.command) command = existing.command;
      if (!command) {
        if (!username || !host) return NextResponse.json({ error: "Username and host are required" }, { status: 400 });
        command = `ssh ${username}@${host}`;
      }
      await connectRemote(sessionId, {
        command,
        cwd: typeof body.cwd === "string" ? body.cwd : undefined,
        password: typeof body.password === "string" && body.password ? body.password : undefined,
        passphrase: typeof body.passphrase === "string" && body.passphrase ? body.passphrase : undefined,
      });
      return NextResponse.json(await getRemoteStateWithStatus(sessionId));
    }
    if (action === "disconnect") {
      await disconnectRemote(sessionId);
      return NextResponse.json(await getRemoteStateWithStatus(sessionId));
    }
    if (action === "chdir") {
      await setRemoteCwd(sessionId, String(body.cwd ?? ""));
      return NextResponse.json(await getRemoteStateWithStatus(sessionId));
    }
    return NextResponse.json({ error: "Unknown remote action" }, { status: 400 });
  } catch (error) {
    if (error instanceof RemoteError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
