import { stat } from "fs/promises";
import { resolve } from "path";
import { NextResponse } from "next/server";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { cwdMissingBody } from "@/lib/missing-cwd";
import { createTerminal } from "@/lib/terminal-manager";
import { errorMessage } from "@/lib/errors";
import { getRemoteRuntime, getRemoteStateWithStatus } from "@/lib/remote-connection";
import { resolveRemotePathAccess } from "@/lib/remote-paths";
import { createRemoteTerminal } from "@/lib/remote-terminal-manager";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const body = await req.json() as { id?: unknown; cwd?: unknown; cols?: unknown; rows?: unknown; sessionId?: unknown };
    if (body.id !== undefined && (typeof body.id !== "string" || !/^[a-f0-9]{32}$/.test(body.id))) {
      return NextResponse.json({ error: "Invalid terminal id" }, { status: 400 });
    }
    if (typeof body.cwd !== "string" || !body.cwd.trim()) {
      return NextResponse.json({ error: "cwd required" }, { status: 400 });
    }
    if (typeof body.sessionId === "string" && body.sessionId && (await getRemoteStateWithStatus(body.sessionId)).connected) {
      const runtime = await getRemoteRuntime(body.sessionId);
      if (!runtime) return NextResponse.json({ error: "Remote is disconnected" }, { status: 409 });
      const access = await resolveRemotePathAccess(runtime, body.cwd, body.sessionId);
      if (!access.byRoot) return NextResponse.json({ error: "Access denied" }, { status: 403 });
      let remoteStat;
      try { remoteStat = await runtime.client.stat(access.mapped); } catch { return NextResponse.json({ error: "cwd not found" }, { status: 400 }); }
      if (!remoteStat.isDirectory) return NextResponse.json({ error: "cwd must be a directory" }, { status: 400 });
      const id = await createRemoteTerminal(body.sessionId, runtime, access.mapped,
        typeof body.cols === "number" ? body.cols : 80,
        typeof body.rows === "number" ? body.rows : 24,
        body.id as string | undefined);
      return NextResponse.json({ id });
    }
    const cwd = resolve(body.cwd);
    let cwdStat;
    try {
      cwdStat = await stat(cwd);
    } catch (error) {
      // A project folder deleted or moved outside pi-web: the typed refusal the
      // other routes give, not a 500 with the OS error text (#1422).
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return NextResponse.json(cwdMissingBody(cwd), { status: 400 });
      throw error;
    }
    if (!cwdStat.isDirectory()) {
      return NextResponse.json({ error: "cwd must be a directory" }, { status: 400 });
    }
    const roots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(cwd, roots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    const id = createTerminal(
      cwd,
      typeof body.cols === "number" ? body.cols : 80,
      typeof body.rows === "number" ? body.rows : 24,
      body.id as string | undefined,
    );
    return NextResponse.json({ id });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
