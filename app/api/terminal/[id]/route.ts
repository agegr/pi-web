import { NextResponse } from "next/server";
import { getTerminalCwd, getTerminalInputWriters, killTerminal, resizeTerminal, writeTerminal } from "@/lib/terminal-manager";
import { orderedTerminalInput, TERMINAL_WRITER_ID } from "@/lib/terminal-input-order";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const cwd = getTerminalCwd(id);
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
      const ordered = typeof body.writerId === "string" && TERMINAL_WRITER_ID.test(body.writerId)
        && typeof body.seq === "number" && Number.isInteger(body.seq) && body.seq >= 1;
      if ((body.writerId !== undefined || body.seq !== undefined) && !ordered) {
        return NextResponse.json({ error: "Invalid terminal command" }, { status: 400 });
      }
      if (ordered) {
        const writers = getTerminalInputWriters(id);
        if (!writers) return NextResponse.json({ error: "Terminal not found" }, { status: 404 });
        // The response waits until this seq reaches the PTY in order; a gap or poisoned
        // writer resolves the held requests with an error so the client stops sending.
        const applied = await orderedTerminalInput(
          writers, body.writerId as string, body.seq as number, body.data,
          (data) => writeTerminal(id, data),
        );
        if (applied) return NextResponse.json({ success: true });
        // A closed terminal rejects held requests with 404; a poisoned writer gets 409.
        return getTerminalInputWriters(id)
          ? NextResponse.json({ error: "Terminal input stream broken; reconnect to continue typing" }, { status: 409 })
          : NextResponse.json({ error: "Terminal not found" }, { status: 404 });
      }
      return writeTerminal(id, body.data)
        ? NextResponse.json({ success: true })
        : NextResponse.json({ error: "Terminal not found" }, { status: 404 });
    }
    if (body.type === "resize" && Number.isInteger(body.cols) && Number.isInteger(body.rows)
      && (body.cols as number) >= 2 && (body.cols as number) <= 1000
      && (body.rows as number) >= 1 && (body.rows as number) <= 1000) {
      return resizeTerminal(id, body.cols as number, Math.max(2, body.rows as number))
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
  killTerminal(id);
  return NextResponse.json({ success: true });
}
