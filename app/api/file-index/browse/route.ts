import { NextRequest, NextResponse } from "next/server";
import { isWindowsAbsolutePath } from "@/lib/paths";
import { listAtPath } from "@/lib/path-listing";

const MAX_PATH_LENGTH = 500;
/** Mid-typing prefixes name no directory yet; without entries that is not an error. */
const UNLISTABLE_CODE = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG"]);

// GET /api/file-index/browse?cwd=/abs/path&path=../other/src
// The project index holds only the cwd's files; this lists one directory
// outside it, for the @ menu: file and folder names under the typed prefix,
// capped at PATH_LISTING_LIMIT (`truncated`). Reading one still goes through
// /api/files and its allow-list. Like the cwd picker's /api/cwd/browse it
// lists any readable directory, with no allow-list — the user names the path,
// the menu never wanders on its own — and, unlike it, names files too.
export async function GET(req: NextRequest) {
  const cwd = req.nextUrl.searchParams.get("cwd") ?? "";
  if (!cwd || (!cwd.startsWith("/") && !isWindowsAbsolutePath(cwd))) {
    return NextResponse.json({ error: "cwd must be an absolute path" }, { status: 400 });
  }
  const raw = req.nextUrl.searchParams.get("path") ?? "";
  if (!raw) {
    return NextResponse.json({ error: "path is required" }, { status: 400 });
  }
  // Refused rather than cut: a cut path lists another directory than typed.
  if (raw.length > MAX_PATH_LENGTH) {
    return NextResponse.json({ error: "path is too long" }, { status: 400 });
  }

  try {
    return NextResponse.json(await listAtPath(cwd, raw));
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (UNLISTABLE_CODE.has(code)) return NextResponse.json({ entries: [], truncated: false });
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
