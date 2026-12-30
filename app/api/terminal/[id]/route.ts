import { NextResponse } from "next/server";
import { getTerminalCwd, killTerminal, resizeTerminal, writeTerminal, writeTerminalInOrder } from "@/lib/terminal-manager";
import { TERMINAL_WRITER_ID } from "@/lib/terminal-input-order";
import { errorMessage } from "@/lib/errors";
import { getRemoteTerminalCwd, hasRemoteTerminal, killRemoteTerminal, resizeRemoteTerminal, writeRemoteTerminal, writeRemoteTerminalInOrder } from "@/lib/remote-terminal-manager";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cwd = hasRemoteTerminal(id) ? getRemoteTerminalCwd(id) : getTerminalCwd(id);
  return cwd
    ? NextResponse.json({ id, cwd })
    : NextResponse.json({ error: "Terminal expired or closed" }, { status: 404 });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await req.json() as { type?: unknown; data?: unknown; cols?: unknown; rows?: unknown; writerId?: unknown; seq?: unknown };
    if (body.type === "input" && typeof body.data === "string" && body.data.length <= 64 * 1024) {
      // A page opened before an update sends no seq, and one request at a time.
      if (body.writerId !== undefined || body.seq !== undefined) {
        if (typeof body.writerId !== "string" || !TERMINAL_WRITER_ID.test(body.writerId)
          || !Number.isSafeInteger(body.seq) || (body.seq as number) < 1) {
          return NextResponse.json({ error: "Invalid terminal command" }, { status: 400 });
        }
        const written = hasRemoteTerminal(id)
          ? await writeRemoteTerminalInOrder(id, body.writerId, body.seq as number, body.data)
          : await writeTerminalInOrder(id, body.writerId, body.seq as number, body.data);
        if (written) return NextResponse.json({ success: true });
        return written === null
          ? NextResponse.json({ error: "Terminal not found" }, { status: 404 })
          : NextResponse.json({ error: "Some terminal input was lost on the way, so what followed it was not typed. Reconnect to continue." }, { status: 409 });
      }
      return (hasRemoteTerminal(id) ? writeRemoteTerminal(id, body.data) : writeTerminal(id, body.data))
        ? NextResponse.json({ success: true })
        : NextResponse.json({ error: "Terminal not found" }, { status: 404 });
    }
    if (body.type === "resize" && Number.isInteger(body.cols) && Number.isInteger(body.rows)
      && (body.cols as number) >= 2 && (body.cols as number) <= 1000
      && (body.rows as number) >= 1 && (body.rows as number) <= 1000) {
      return (hasRemoteTerminal(id)
        ? resizeRemoteTerminal(id, body.cols as number, Math.max(2, body.rows as number))
        : resizeTerminal(id, body.cols as number, Math.max(2, body.rows as number)))
        ? NextResponse.json({ success: true })
        : NextResponse.json({ error: "Terminal not found" }, { status: 404 });
    }
    return NextResponse.json({ error: "Invalid terminal command" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (hasRemoteTerminal(id)) killRemoteTerminal(id);
  else killTerminal(id);
  return NextResponse.json({ success: true });
}
