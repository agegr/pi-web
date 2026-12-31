import { NextResponse } from "next/server";
import { isAbsolute } from "path";
import { errorMessage } from "@/lib/errors";
import { allowFileRoot } from "@/lib/file-access";
import { invalidateModelsCache } from "@/lib/models-cache";
import { MovedFolderError, planMovedFolderLink } from "@/lib/moved-folder";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { destroyRpcSessionsForCwd, hasBusyRpcSessionForCwd } from "@/lib/rpc-manager";
import { invalidateSessionListCache, readSessionHeader, resolveSessionPath } from "@/lib/session-reader";
import { invalidateProjectCache } from "@/lib/worktree";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function refusal(status: number, code: string, error: string, path?: string) {
  return NextResponse.json({ error, code, ...(path ? { path } : {}) }, { status, headers: NO_STORE });
}

// POST /api/sessions/[id]/moved-folder - body { cwd }: the session's folder was
// moved to `cwd`, so its old path becomes a link there (lib/moved-folder.ts).
// The old path is read from the session file, never taken from the request.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isApiRequestAllowed(req)) return refusal(403, "request-denied", "Untrusted API request");
  if (!hasJsonContentType(req)) return refusal(415, "request-denied", "Content-Type must be application/json");
  const { id } = await params;

  try {
    const body = await req.json().catch(() => null) as { cwd?: unknown } | null;
    const targetCwd = typeof body?.cwd === "string" ? body.cwd.trim() : "";
    if (!isAbsolute(targetCwd)) return refusal(400, "cwd-invalid", "cwd must be an absolute path");
    const sessionPath = await resolveSessionPath(id);
    const cwd = sessionPath ? readSessionHeader(sessionPath)?.cwd : undefined;
    if (!cwd) return refusal(404, "not_found", "Session not found");

    const link = planMovedFolderLink(cwd, targetCwd);
    if (hasBusyRpcSessionForCwd(cwd)) {
      return refusal(409, "session-busy", "Wait for the project's running session to finish");
    }
    // An open wrapper loaded its context files, skills and settings from a folder that was not
    // there: it closes, and the next request starts one in the linked folder. The wrappers are
    // picked before the link exists, since after it the old path also names the new folder's.
    const closing = destroyRpcSessionsForCwd(cwd);
    try {
      link.create();
    } finally {
      await closing;
    }
    invalidateProjectCache();
    invalidateModelsCache();
    invalidateSessionListCache();
    // The file routes authorize the resolved path, as for a new session's folder.
    allowFileRoot(link.target);
    return NextResponse.json({ path: link.path, target: link.target }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof MovedFolderError) {
      return refusal(error.code === "cwd-invalid" ? 400 : 409, error.code, error.message, error.path);
    }
    return refusal(500, "failed", errorMessage(error));
  }
}
