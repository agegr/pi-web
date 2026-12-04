import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import {
  allowFileRoot,
  getAllowedFileRoots,
  isExistingFilePathAllowed,
  isFilePathAllowed,
} from "@/lib/file-access";
import { checkLinkedDirectoryApproval, withOutsideLinkTargets } from "@/lib/linked-directory";
import {
  DOCX_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_BYTES,
  documentPreviewKind,
  getAudioMime,
  getDocumentMime,
  getFileExt,
  getImageMime,
  getVideoMime,
} from "@/lib/file-types";
import { resolveDirentIsDirectory } from "@/lib/file-dirent";
import { getFileTreeHiddenReasons } from "@/lib/file-tree-visibility";
import { isFilePathReferencedBySession } from "@/lib/session-file-references";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  inspectUploadTargets,
  parseUploadConflictStrategy,
  prepareUploadDestination,
  replaceFileContents,
  validateUploadPaths,
} from "@/lib/file-upload";
import { parseFormDataWithinLimit, readBodyWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";
import { filePathFromApiSegments, samePath } from "@/lib/paths";
import { hasParentDirectorySegment } from "@/lib/path-security";
import { readTextPreviewChunk } from "@/lib/text-preview";
import { registerFileWatch } from "@/lib/file-watch-registry";
import { isSessionId } from "@/lib/ssh-remote-workspace";
import { inspectRemoteWorkspace, resolveRemoteUploadWorkspace, uploadToRemoteWorkspace } from "@/lib/ssh-remote-upload";
import { FILE_WATCH_HEARTBEAT_MS } from "@/lib/file-version";
import { pageStreamLabel, registerPageStream } from "@/lib/page-stream-registry";
import { contentDisposition } from "@/lib/content-disposition";
import { frameAncestorsDirective } from "@/lib/frame-ancestors";
import { EXT_TO_LANGUAGE } from "@/lib/file-languages";
import { errorMessage } from "@/lib/errors";
import { createDirectory, deleteEntry, FileManageError, moveEntry, resolveManagedDirectory } from "@/lib/file-manage";
import { MAX_TEXT_EDIT_REQUEST_BYTES, TextEditError } from "@/lib/text-edit";
import { resolveEditableFile, writeEditedTextFile } from "@/lib/text-edit-write";

const FILE_REQUEST_TYPES = ["list", "read", "download", "meta", "preview", "watch"] as const;
type FileRequestType = typeof FILE_REQUEST_TYPES[number];
const FILE_REQUEST_TYPE_SET = new Set<string>(FILE_REQUEST_TYPES);
// One limit for a request's files together; a single file may use all of it.
const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
// Multipart boundaries and headers are not file bytes, but must be bounded too.
// A folder adds a part per file for its path, so thousands of files need room.
const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 16 * 1024 * 1024;

function getLanguage(filePath: string): string {
  const base = path.basename(filePath).toLowerCase();
  // Special full-name matches
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === ".env" || base.startsWith(".env.")) return "bash";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  const ext = base.split(".").pop() ?? "";
  return EXT_TO_LANGUAGE[ext] ?? "text";
}

function parseFileRequestType(value: string): FileRequestType | null {
  return FILE_REQUEST_TYPE_SET.has(value) ? (value as FileRequestType) : null;
}

// Uploads and the explorer's other writes check their folder the same way.
async function getUploadDirectory(segments: string[]): Promise<
  { directory: string } | { response: NextResponse }
> {
  try {
    return { directory: resolveManagedDirectory(filePathFromApiSegments(segments), await getAllowedFileRoots()) };
  } catch (error) {
    if (error instanceof FileManageError) {
      return { response: NextResponse.json({ error: error.message }, { status: error.status }) };
    }
    throw error;
  }
}

// A directory link whose target is outside the allowed roots is listed but not
// browsable. Allowing it is the operator's explicit choice, the same one as
// selecting that directory as a workspace, and lasts until the server restarts.
async function allowLinkedDirectory(
  request: NextRequest,
  segments: string[],
): Promise<NextResponse> {
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  const body = await request.json().catch(() => null) as { target?: unknown } | null;
  if (typeof body?.target !== "string" || !body.target) {
    return NextResponse.json({ error: "target must be the link target shown in the listing" }, { status: 400 });
  }
  const approval = checkLinkedDirectoryApproval(
    filePathFromApiSegments(segments),
    body.target,
    await getAllowedFileRoots(),
  );
  if (!approval.ok) {
    return NextResponse.json({ error: approval.error }, { status: approval.status });
  }
  if (!approval.alreadyAllowed) allowFileRoot(approval.target);
  return NextResponse.json({ path: approval.target });
}

const MANAGE_TYPES = new Set(["mkdir", "move", "delete"]);

// mkdir: the path is the parent folder, body { name }. move: the path is the
// entry, body { destination, name } (a rename keeps its folder). delete: the
// path is the entry. The explorer refreshes itself afterwards.
async function manageEntry(request: NextRequest, segments: string[], type: string): Promise<NextResponse> {
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  const body = await request.json().catch(() => null) as { name?: unknown; destination?: unknown } | null;
  const target = filePathFromApiSegments(segments);
  const roots = await getAllowedFileRoots();
  try {
    if (type === "mkdir") {
      return NextResponse.json({ path: await createDirectory(target, body?.name, roots) });
    }
    if (type === "move") {
      if (typeof body?.destination !== "string" || !body.destination) {
        return NextResponse.json({ error: "destination must be a folder path" }, { status: 400 });
      }
      return NextResponse.json({ path: await moveEntry(target, body.destination, body.name, roots) });
    }
    await deleteEntry(target, roots);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof FileManageError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

// The file viewer's save (ADR 0009): the path is an existing file, the body
// { text, base } its new text and the hash of the bytes the editor started from.
async function writeTextFile(request: NextRequest, segments: string[]): Promise<NextResponse> {
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: { text?: unknown; base?: unknown } | null;
  try {
    const bytes = await readBodyWithinLimit(request, MAX_TEXT_EDIT_REQUEST_BYTES);
    body = JSON.parse(new TextDecoder().decode(bytes)) as { text?: unknown; base?: unknown } | null;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "File too large to edit here" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  try {
    const result = await writeEditedTextFile(
      filePathFromApiSegments(segments),
      body?.text,
      body?.base,
      await getAllowedFileRoots(),
    );
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof FileManageError || error instanceof TextEditError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

function parseUploadPaths(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  try {
    const { path: segments } = await params;
    const type = request.nextUrl.searchParams.get("type") ?? "upload";
    if (type === "allow-link") return await allowLinkedDirectory(request, segments);
    if (MANAGE_TYPES.has(type)) return await manageEntry(request, segments, type);
    if (type === "write") return await writeTextFile(request, segments);

    const uploadDirectory = await getUploadDirectory(segments);
    if ("response" in uploadDirectory) return uploadDirectory.response;
    const { directory } = uploadDirectory;

    // A session whose file and shell tools are routed to another machine (the
    // `pi-ssh-remote` extension) works in a folder that is not on this server:
    // its upload belongs there, and so are its conflicts. The request never
    // names a host — the session's own record says where it works, and only an
    // endpoint that extension recorded can be written to. A session that
    // recorded a workspace this server cannot write to is refused rather than
    // quietly written here, where the session cannot see it.
    const sessionId = request.nextUrl.searchParams.get("sessionId");
    if (sessionId !== null && !isSessionId(sessionId)) {
      return NextResponse.json({ error: "Unknown session" }, { status: 400 });
    }
    const remote = sessionId === null
      ? ({ kind: "local" } as const)
      : await resolveRemoteUploadWorkspace(sessionId);
    if (remote.kind === "refusal") {
      return NextResponse.json({ error: remote.reason }, { status: 422 });
    }
    const remoteInfo = remote.kind === "remote"
      ? { endpoint: remote.workspace.target.endpoint, directory: remote.workspace.target.cwd }
      : undefined;

    // Each file's path is relative to the upload folder: its name, or
    // `folder/sub/name` for a file of an uploaded folder.
    if (type === "upload-check") {
      const body = await request.json().catch(() => null) as { paths?: unknown } | null;
      const uploadPaths = parseUploadPaths(body?.paths);
      if (!uploadPaths) {
        return NextResponse.json({ error: "paths must be an array of strings" }, { status: 400 });
      }
      const validationError = validateUploadPaths(uploadPaths);
      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }
      if (remote.kind === "remote") {
        // The replace-or-skip question has to be about the folder the files go
        // to, which is on the far machine, not the one this page lists.
        const inspected = await inspectRemoteWorkspace(remote.workspace, directory, uploadPaths);
        if ("refusal" in inspected) {
          return NextResponse.json({ error: inspected.refusal }, { status: 422 });
        }
        return NextResponse.json({
          conflicts: inspected.conflicts,
          nonReplaceable: inspected.nonReplaceable,
          ...(remoteInfo ? { remote: remoteInfo } : {}),
        });
      }
      return NextResponse.json(inspectUploadTargets(directory, uploadPaths));
    }

    if (type !== "upload") {
      return NextResponse.json({ error: "Invalid upload request type" }, { status: 400 });
    }

    const strategy = parseUploadConflictStrategy(request.nextUrl.searchParams.get("conflict"));
    if (!strategy) {
      return NextResponse.json({ error: "Invalid conflict strategy" }, { status: 400 });
    }

    let formData: FormData;
    try {
      formData = await parseFormDataWithinLimit(request, MAX_UPLOAD_REQUEST_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return NextResponse.json({ error: "Uploads must total 100MB or less" }, { status: 413 });
      }
      throw error;
    }
    const files = formData.getAll("files").filter((entry): entry is File => typeof entry !== "string");
    if (files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) {
      return NextResponse.json({ error: "Uploads must total 100MB or less" }, { status: 413 });
    }
    // A `paths` entry beside each file; without them, each file's own name.
    const pathEntries = formData.getAll("paths");
    if (pathEntries.length > 0 && (pathEntries.length !== files.length || pathEntries.some((entry) => typeof entry !== "string"))) {
      return NextResponse.json({ error: "paths must name each file" }, { status: 400 });
    }
    const uploadPaths = pathEntries.length > 0 ? pathEntries as string[] : files.map((file) => file.name);
    const validationError = validateUploadPaths(uploadPaths);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    if (remote.kind === "remote") {
      // `error` refuses the whole upload before anything is sent, as the local
      // path does: the far folder is asked first, so a name that is already
      // there is a 409 with `conflicts`, and the explorer may offer Replace.
      if (strategy === "error") {
        const inspected = await inspectRemoteWorkspace(remote.workspace, directory, uploadPaths);
        if ("refusal" in inspected) {
          return NextResponse.json({ error: inspected.refusal }, { status: 422 });
        }
        if (inspected.conflicts.length > 0) {
          return NextResponse.json({
            conflicts: inspected.conflicts,
            nonReplaceable: inspected.nonReplaceable,
            ...(remoteInfo ? { remote: remoteInfo } : {}),
          }, { status: 409 });
        }
      }
      const remoteFiles: Array<{ path: string; bytes: Uint8Array }> = [];
      const remoteErrors: Array<{ name: string; error: string }> = [];
      for (const [index, file] of files.entries()) {
        try {
          remoteFiles.push({ path: uploadPaths[index], bytes: Buffer.from(await file.arrayBuffer()) });
        } catch (error) {
          remoteErrors.push({ name: uploadPaths[index], error: errorMessage(error) });
        }
      }
      const pushed = await uploadToRemoteWorkspace(remote.workspace, directory, remoteFiles, strategy);
      if ("refusal" in pushed) {
        return NextResponse.json({ error: pushed.refusal }, { status: 422 });
      }
      // A name that appeared between the check and the push is the same
      // per-file refusal the local path gives for that race.
      const errors = [...remoteErrors, ...pushed.errors, ...pushed.conflicts.map((name) => ({ name, error: "Already exists" }))];
      return NextResponse.json(
        {
          uploaded: pushed.uploaded,
          skipped: pushed.skipped,
          errors,
          ...(remoteInfo ? { remote: { ...remoteInfo, directory: pushed.directory } } : {}),
        },
        { status: errors.length > 0 ? 207 : 200 },
      );
    }

    const inspection = inspectUploadTargets(directory, uploadPaths);
    if (strategy === "error" && inspection.conflicts.length > 0) {
      return NextResponse.json({
        error: "One or more files already exist",
        conflicts: inspection.conflicts,
        nonReplaceable: inspection.nonReplaceable,
      }, { status: 409 });
    }

    const conflictSet = new Set(inspection.conflicts);
    const nonReplaceableSet = new Set(inspection.nonReplaceable);
    const uploaded: string[] = [];
    const skipped: string[] = [];
    const errors: Array<{ name: string; error: string }> = [];
    // Files this upload wrote, by device and inode: on a case-insensitive disk
    // `a.txt` and `A.txt` are one file, and the second never replaces the first.
    const written = new Set<string>();
    // A name gone since the check has no key: it is written again, as before.
    const fileKey = (target: string): string | undefined => {
      try {
        const stat = fs.lstatSync(target);
        return `${stat.dev}:${stat.ino}`;
      } catch {
        return undefined;
      }
    };

    for (const [index, file] of files.entries()) {
      const uploadPath = uploadPaths[index];
      if (conflictSet.has(uploadPath) && strategy === "skip") {
        skipped.push(uploadPath);
        continue;
      }
      if (conflictSet.has(uploadPath) && nonReplaceableSet.has(uploadPath)) {
        errors.push({ name: uploadPath, error: "Cannot replace a directory or symbolic link" });
        continue;
      }

      let bytes: Buffer;
      try {
        bytes = Buffer.from(await file.arrayBuffer());
      } catch (error) {
        errors.push({ name: uploadPath, error: errorMessage(error) });
        continue;
      }

      try {
        const destination = prepareUploadDestination(directory, uploadPath);
        // Async writes: a 100MB file written synchronously would stall every
        // stream and request this process serves until the disk catches up.
        // `wx` refuses whatever appeared there since, a link included.
        if (conflictSet.has(uploadPath)) {
          const key = fileKey(destination);
          if (key && written.has(key)) {
            throw Object.assign(new Error("Already exists"), { code: "EEXIST" });
          }
          await replaceFileContents(destination, bytes);
        } else {
          await fs.promises.writeFile(destination, bytes, { flag: "wx" });
        }
        const key = fileKey(destination);
        if (key) written.add(key);
        uploaded.push(uploadPath);
      } catch (error) {
        // Something took the name since the check, or another file of this
        // upload did on a case-insensitive disk (`A/x` and `a/x`): said
        // without the errno text, which carries the server's absolute path.
        const exists = (error as NodeJS.ErrnoException).code === "EEXIST";
        errors.push({ name: uploadPath, error: exists ? "Already exists" : errorMessage(error) });
      }
    }

    return NextResponse.json(
      { uploaded, skipped, errors },
      { status: errors.length > 0 ? 207 : 200 },
    );
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

function createFileBodyStream(filePath: string, range?: { start: number; end: number }): ReadableStream<Uint8Array> {
  const fileStream = fs.createReadStream(filePath, range);
  let closed = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      fileStream.on("data", (chunk: Buffer) => {
        if (closed) return;
        try {
          controller.enqueue(new Uint8Array(chunk));
          // A client slower than the disk must not make the whole file pile up in memory.
          if ((controller.desiredSize ?? 1) <= 0) fileStream.pause();
        } catch {
          closed = true;
          fileStream.destroy();
        }
      });
      fileStream.once("end", () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // The browser may cancel media probes before the file stream ends.
        }
      });
      fileStream.once("error", (error) => {
        if (closed) return;
        closed = true;
        try {
          controller.error(error);
        } catch {
          // The response was already abandoned by the client.
        }
      });
    },
    pull() {
      if (!closed) fileStream.resume();
    },
    cancel() {
      closed = true;
      fileStream.destroy();
    },
  });
}

function streamFile(filePath: string, stat: fs.Stats, contentType: string, rangeHeader: string | null, asDownload = false): Response {
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    // no-transform: Next gzips compressible route responses (SVG among them), a 206 included,
    // which turns a byte range into the range of a different body; file bytes go out as stored.
    "Cache-Control": "no-cache, no-transform",
    "Accept-Ranges": "bytes",
    "Content-Disposition": contentDisposition(asDownload ? "attachment" : "inline", path.basename(filePath), "download"),
    "X-Content-Type-Options": "nosniff",
  };
  // SVG is the only preview type a browser executes as a document. A
  // repo-controlled SVG navigated to directly (for example through a link in
  // a transcript) would otherwise run script in the Pi Web origin, where it
  // can call any /api route. These headers only affect document rendering;
  // <img> preview embedding ignores them.
  if (contentType === "image/svg+xml") {
    headers["Content-Security-Policy"] =
      `default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; ${frameAncestorsDirective()}`;
    headers["Referrer-Policy"] = "no-referrer";
  }

  if (!rangeHeader) {
    return new Response(createFileBodyStream(filePath), {
      headers: {
        ...headers,
        "Content-Length": String(stat.size),
      },
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match || (!match[1] && !match[2])) {
    return new Response(null, {
      status: 416,
      headers: {
        ...headers,
        "Content-Range": `bytes */${stat.size}`,
      },
    });
  }

  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : stat.size - 1;
  if (!match[1] && match[2]) {
    const suffixLength = Number(match[2]);
    start = Math.max(stat.size - suffixLength, 0);
    end = stat.size - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= stat.size) {
    return new Response(null, {
      status: 416,
      headers: {
        ...headers,
        "Content-Range": `bytes */${stat.size}`,
      },
    });
  }

  end = Math.min(end, stat.size - 1);
  const chunkSize = end - start + 1;
  return new Response(createFileBodyStream(filePath, { start, end }), {
    status: 206,
    headers: {
      ...headers,
      "Content-Length": String(chunkSize),
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
    },
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function wrapDocxPreviewHtml(bodyHtml: string, fileName: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light; }
  html, body { margin: 0; min-height: 100%; background: #eef1f5; color: #171717; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 28px; }
  main {
    box-sizing: border-box;
    max-width: 840px;
    min-height: calc(100vh - 56px);
    margin: 0 auto;
    padding: 56px 64px;
    background: #fff;
    box-shadow: 0 8px 28px rgba(15, 23, 42, 0.14);
  }
  .file-title {
    margin: 0 0 28px;
    padding-bottom: 10px;
    border-bottom: 1px solid #e5e7eb;
    color: #6b7280;
    font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    word-break: break-word;
  }
  h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.1em 0 0.45em; color: #111827; }
  p { margin: 0.65em 0; line-height: 1.7; }
  table { border-collapse: collapse; max-width: 100%; margin: 1em 0; }
  th, td { border: 1px solid #d1d5db; padding: 6px 9px; vertical-align: top; }
  img { max-width: 100%; height: auto; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  a { color: #2563eb; }
  @media (max-width: 720px) {
    body { padding: 0; background: #fff; }
    main { min-height: 100vh; padding: 28px 22px; box-shadow: none; }
  }
</style>
</head>
<body>
<main>
<div class="file-title">${escapeHtml(fileName)}</div>
${bodyHtml}
</main>
</body>
</html>`;
}

function isEditableFile(filePath: string, allowedRoots: Set<string>): boolean {
  try {
    resolveEditableFile(filePath, allowedRoots);
    return true;
  } catch {
    return false;
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path: segments } = await params;
    const filePath = filePathFromApiSegments(segments);
    // Authorization collapses `..` lexically, but the filesystem applies it
    // after following links, so `link/../x` names a file beside the link's
    // target, outside the roots. URL parsing already drops real `..` segments;
    // only an encoded slash inside a segment still carries one here. The
    // existing-path check refuses them too, but a file referenced by the
    // session skips that check.
    if (hasParentDirectorySegment(filePath)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    const rawType = request.nextUrl.searchParams.get("type") ?? "list";
    const type = parseFileRequestType(rawType);
    if (!type) {
      return NextResponse.json({ error: "Invalid file request type" }, { status: 400 });
    }
    const sessionId = request.nextUrl.searchParams.get("sessionId");

    const allowedRoots = await getAllowedFileRoots();
    const allowedByRoot = isFilePathAllowed(filePath, allowedRoots);
    const allowedBySessionReference =
      !allowedByRoot &&
      type !== "list" &&
      await isFilePathReferencedBySession(filePath, sessionId);
    if (!allowedByRoot && !allowedBySessionReference) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(filePath);
    } catch {
      if (type !== "watch") {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
    }

    const existingAuthorizationPath = stat ? filePath : path.dirname(filePath);
    if (
      !allowedBySessionReference
      && !isExistingFilePathAllowed(existingAuthorizationPath, allowedRoots)
    ) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    if (type === "read") {
      if (!stat?.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      const imageMime = getImageMime(filePath);
      if (imageMime) {
        if (stat.size > IMAGE_PREVIEW_MAX_BYTES) {
          return NextResponse.json({ error: "Image too large (>10MB)" }, { status: 413 });
        }
        return streamFile(filePath, stat, imageMime, request.headers.get("range"));
      }
      const audioMime = getAudioMime(filePath);
      if (audioMime) {
        return streamFile(filePath, stat, audioMime, request.headers.get("range"));
      }
      const videoMime = getVideoMime(filePath);
      if (videoMime) {
        return streamFile(filePath, stat, videoMime, request.headers.get("range"));
      }
      const documentMime = getDocumentMime(filePath);
      if (documentMime) {
        return streamFile(filePath, stat, documentMime, request.headers.get("range"));
      }
      const rawOffset = request.nextUrl.searchParams.get("offset");
      if (rawOffset !== null && !/^\d+$/.test(rawOffset)) {
        return NextResponse.json({ error: "Invalid text preview offset" }, { status: 400 });
      }
      const offset = Number(rawOffset ?? 0);
      if (!Number.isSafeInteger(offset) || offset > stat.size) {
        return NextResponse.json({ error: "Invalid text preview offset" }, { status: 400 });
      }
      const chunk = readTextPreviewChunk(filePath, stat.size, offset);
      const language = getLanguage(filePath);
      // Editing goes through the explorer's write checks: a file only a
      // session referenced, a link, or one inside .git is shown but not edited.
      if (chunk.edit?.editable && !isEditableFile(filePath, allowedRoots)) {
        chunk.edit = { editable: false, reason: "access" };
      }
      return NextResponse.json({ ...chunk, language, size: stat.size, mtime: stat.mtime.toISOString() });
    }

    if (type === "download") {
      if (!stat?.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      const mime = getImageMime(filePath) || getAudioMime(filePath) || getVideoMime(filePath) || getDocumentMime(filePath) || "application/octet-stream";
      return streamFile(filePath, stat, mime, request.headers.get("range"), true);
    }

    if (type === "meta") {
      if (!stat?.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      const imageMime = getImageMime(filePath);
      const audioMime = getAudioMime(filePath);
      const videoMime = getVideoMime(filePath);
      const documentMime = getDocumentMime(filePath);
      return NextResponse.json({
        size: stat.size,
        // The watch's `change` events carry the same pair (lib/file-version.ts).
        mtime: stat.mtime.toISOString(),
        language: getLanguage(filePath),
        mime: imageMime || audioMime || videoMime || documentMime || "text/plain",
        previewKind: documentPreviewKind(filePath),
      });
    }

    if (type === "preview") {
      if (!stat?.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      if (getFileExt(filePath) !== "docx") {
        return NextResponse.json({ error: "Preview not available for this file type" }, { status: 400 });
      }
      if (stat.size > DOCX_PREVIEW_MAX_BYTES) {
        return NextResponse.json({ error: "DOCX too large for preview (>10MB)" }, { status: 413 });
      }

      const mammoth = await import("mammoth");
      const result = await mammoth.convertToHtml(
        { path: filePath },
        {
          externalFileAccess: false,
          convertImage: mammoth.images.dataUri,
        }
      );
      const html = wrapDocxPreviewHtml(result.value, path.basename(filePath));
      return new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
          "Content-Security-Policy": `default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; ${frameAncestorsDirective()}`,
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (type === "watch") {
      if (stat && !stat.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      let watcher: fs.FSWatcher | null = null;
      // The debug panel's count of open watches; released when the watcher fails or the client cancels.
      let releaseWatch: (() => void) | null = null;
      let lastMtimeMs = stat?.mtimeMs ?? 0;
      let lastCtimeMs = stat?.ctimeMs ?? 0;
      let lastIno = stat?.ino ?? 0;
      let lastSize = stat?.size ?? 0;
      let lastExists = stat !== undefined;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      const stream = new ReadableStream({
        start(controller) {
          const send = (eventName: string, data: Record<string, unknown>) => {
            const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
            try {
              controller.enqueue(new TextEncoder().encode(payload));
            } catch {
              // client disconnected
              clearInterval(heartbeat);
            }
          };
          try {
            const watchedDirectory = path.dirname(filePath);
            watcher = fs.watch(watchedDirectory, (_eventType, changedName) => {
              if (
                changedName != null
                && !samePath(path.join(watchedDirectory, changedName.toString()), filePath)
              ) return;
              try {
                const s = fs.statSync(filePath);
                // Some platforms emit watch events for file reads/attribute
                // access. Ignore those or the client's refresh read loops.
                if (
                  lastExists
                  && s.mtimeMs === lastMtimeMs
                  && s.ctimeMs === lastCtimeMs
                  && s.ino === lastIno
                  && s.size === lastSize
                ) return;
                lastExists = true;
                lastMtimeMs = s.mtimeMs;
                lastCtimeMs = s.ctimeMs;
                lastIno = s.ino;
                lastSize = s.size;
                send("change", { mtime: s.mtime.toISOString(), size: s.size });
              } catch {
                if (!lastExists) return;
                lastExists = false;
                send("change", { mtime: new Date().toISOString(), size: 0 });
              }
            });
            watcher.on("error", () => {
              clearInterval(heartbeat);
              try { watcher?.close(); } catch { /* ignore */ }
              watcher = null;
              releaseWatch?.();
              try { controller.close(); } catch { /* ignore */ }
            });
            // Counted, and listed under the page that opened it (`?holder=`).
            const releaseCount = registerFileWatch();
            const releasePage = registerPageStream(pageStreamLabel("file-watch", request));
            releaseWatch = () => {
              releaseCount();
              releasePage();
            };
            // A client gone without a cancel (a phone off the network) would keep
            // the watcher, and its place in the debug panel's count, forever.
            const onAbort = () => {
              clearInterval(heartbeat);
              try { watcher?.close(); } catch { /* ignore */ }
              watcher = null;
              releaseWatch?.();
              try { controller.close(); } catch { /* ignore */ }
            };
            if (request.signal.aborted) {
              onAbort();
              return;
            }
            request.signal.addEventListener("abort", onAbort, { once: true });
            // The client snapshots only after this event, so emit it after the
            // watcher exists to avoid dropping changes between those steps.
            send("connected", { filePath });
            heartbeat = setInterval(() => send("ping", {}), FILE_WATCH_HEARTBEAT_MS);
          } catch {
            send("error", { message: "Failed to watch file" });
            controller.close();
          }
        },
        cancel() {
          clearInterval(heartbeat);
          try { watcher?.close(); } catch { /* ignore */ }
          releaseWatch?.();
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    // type === "list"
    if (!stat?.isDirectory()) {
      return NextResponse.json({ error: "Not a directory" }, { status: 400 });
    }

    // `hidden=1` (the explorer's "show hidden" switch) also lists what Git
    // ignores and what the name list hides, marked with the reason; `.git`
    // and `.DS_Store` stay out either way.
    const showHidden = request.nextUrl.searchParams.get("hidden") === "1";
    // Avoid per-entry stat calls for normal files and directories. Symlinks and
    // filesystems without directory type information use the stat fallback.
    const dirents = fs.readdirSync(filePath, { withFileTypes: true });
    const hiddenReason = await getFileTreeHiddenReasons(filePath, dirents.map((d) => d.name));
    const entries = dirents
      .flatMap((d) => {
        const hidden = hiddenReason(d.name);
        if (hidden === "always" || (hidden && !showHidden)) return [];
        const isDir = resolveDirentIsDirectory(d, path.join(filePath, d.name));
        if (isDir === null) return [];
        const entry = { name: d.name, isDir, size: 0, modified: "" };
        return [hidden ? { ...entry, hidden } : entry];
      })
      .sort((a, b) => {
        // Dirs first, then files, both alphabetically
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    return NextResponse.json({
      entries: withOutsideLinkTargets(filePath, entries, dirents, allowedRoots),
      path: filePath,
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
