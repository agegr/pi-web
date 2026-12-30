import path from "path";
import type { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import mammoth from "mammoth";
import {
  DOCX_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  documentPreviewKind,
  getAudioMime,
  getDocumentMime,
  getImageMime,
  getVideoMime,
} from "./file-types";
import { languageOfFile } from "./file-languages";
import { isFilePathReferencedBySession } from "./session-file-references";
import { encodeEditedText, sha256Hex, textEditInfo } from "./text-edit";
import { compareFileNames } from "./search-tree";
import { getRemoteRuntime, RemoteError, shellQuote, type RemoteRuntime, type RemoteStat, type RemoteClient } from "./remote-connection";
import { parseUploadConflictStrategy, parseUploadPaths, validateUploadPaths, isGitName } from "./file-upload";
import { looksBinary, utf8SequenceLength } from "./text-preview";
import { namesETag } from "./file-stream-response";
import { parseFormDataWithinLimit, RequestBodyTooLargeError } from "./bounded-form-data";
import { contentDisposition } from "./content-disposition";
import { frameAncestorsDirective } from "./frame-ancestors";
import {
  normalizeRemotePath,
  isWithinRoot,
  resolveRemotePathAccess,
} from "./remote-paths";

const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 16 * 1024 * 1024;

async function remoteLstatOrNull(client: RemoteClient, target: string): Promise<RemoteStat | null> {
  try {
    return await client.lstat(target);
  } catch (error) {
    if (error instanceof RemoteError && error.status === 404) return null;
    if ((error as { code?: number }).code === 2) return null;
    throw error;
  }
}

async function existingRemoteDestination(client: RemoteClient, directory: string, uploadPath: string): Promise<string | null> {
  const segments = uploadPath.split("/");
  let current = directory;
  for (const segment of segments.slice(0, -1)) {
    current = path.posix.join(current, segment);
    const stat = await remoteLstatOrNull(client, current);
    if (!stat || !stat.isDirectory || stat.isSymbolicLink) return null;
  }
  return path.posix.join(current, segments[segments.length - 1]);
}

async function inspectRemoteUploadTargets(client: RemoteClient, directory: string, uploadPaths: string[]) {
  const conflicts: string[] = [];
  const nonReplaceable: string[] = [];
  for (const uploadPath of uploadPaths) {
    const destination = await existingRemoteDestination(client, directory, uploadPath);
    const stat = destination ? await remoteLstatOrNull(client, destination) : null;
    if (!stat) continue;
    conflicts.push(uploadPath);
    if (!stat.isFile || stat.isSymbolicLink) nonReplaceable.push(uploadPath);
  }
  return { conflicts, nonReplaceable };
}

async function prepareRemoteDestination(client: RemoteClient, directory: string, uploadPath: string): Promise<string> {
  const segments = uploadPath.split("/");
  let current = directory;
  for (const segment of segments.slice(0, -1)) {
    current = path.posix.join(current, segment);
    const stat = await remoteLstatOrNull(client, current);
    if (!stat) {
      await client.mkdir(current);
      continue;
    }
    if (!stat.isDirectory || stat.isSymbolicLink) throw new Error("Cannot write through a file or symbolic link");
  }
  const destination = path.posix.join(current, segments[segments.length - 1]);
  const existing = await remoteLstatOrNull(client, destination);
  if (existing && (!existing.isFile || existing.isSymbolicLink)) {
    throw new Error("Cannot replace a directory or symbolic link");
  }
  return destination;
}

export type RemoteFileRequestType = "list" | "read" | "download" | "meta" | "preview" | "watch" | "html-preview";

const HIDDEN_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__", ".turbo", ".cache",
  "coverage", ".pytest_cache", ".mypy_cache", "target", "vendor", ".DS_Store",
]);
const ALWAYS_HIDDEN = new Set([".git", ".DS_Store"]);

function jsonError(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status });
}

function remotePathError(error: unknown): NextResponse {
  if (error instanceof RemoteError) return jsonError(error.message, error.status);
  return jsonError(error instanceof Error ? error.message : String(error), 500);
}

type AuthResult = { ok: true; filePath: string; byRoot: boolean } | { ok: false; response: NextResponse };

// Authorization has two layers: a lexical check against the (unresolved) remote
// root, then — only for paths that pass it — a canonical (symlink-resolved)
// check against the same root. A path that is lexically inside the root but
// whose target escapes it via a symlink is denied outright; `bySession` is only
// a fallback for paths that are legitimately outside the root to begin with
// (e.g. a tool wrote somewhere else and the session referenced it).
async function authorize(runtime: RemoteRuntime, filePath: string, type: RemoteFileRequestType, sessionId: string | null): Promise<AuthResult> {
  if (filePath.includes("\0")) return { ok: false, response: jsonError("Access denied", 403) };
  const access = await resolveRemotePathAccess(runtime, filePath, sessionId);
  const lexicalByRoot = isWithinRoot(access.mapped, access.root);
  if (lexicalByRoot) {
    if (!access.byRoot) return { ok: false, response: jsonError("Access denied", 403) };
    return { ok: true, filePath: access.mapped, byRoot: true };
  }
  const bySession = type !== "list" && Boolean(sessionId) && (
    await isFilePathReferencedBySession(access.mapped, sessionId as string)
    || (access.mapped !== access.requested && await isFilePathReferencedBySession(access.requested, sessionId as string))
  );
  if (!bySession) return { ok: false, response: jsonError("Access denied", 403) };
  return { ok: true, filePath: access.mapped, byRoot: false };
}

function modifiedOf(stat: RemoteStat): string {
  return new Date(stat.mtimeMs).toISOString();
}

async function readRemoteTextChunk(runtime: RemoteRuntime, filePath: string, offset: number) {
  const head = await runtime.client.readRange(filePath, 0, 2);
  const fileSize = head.stat.size;
  const length = Math.min(TEXT_PREVIEW_MAX_BYTES + 1, Math.max(0, fileSize - offset));
  const chunk = length > 0 ? await runtime.client.readRange(filePath, offset, length) : { buffer: Buffer.alloc(0), stat: head.stat };
  const buffer = chunk.buffer;
  const bytesRead = buffer.length;
  if (offset === 0 && looksBinary(buffer, bytesRead)) {
    return { content: "", nextOffset: 0, truncated: false, binary: true, size: fileSize, mtime: modifiedOf(chunk.stat), stat: chunk.stat };
  }
  let end = Math.min(bytesRead, TEXT_PREVIEW_MAX_BYTES);
  const utf16 = head.buffer[0] === 0xff && head.buffer[1] === 0xfe ? "utf-16le"
    : head.buffer[0] === 0xfe && head.buffer[1] === 0xff ? "utf-16be" : null;
  if (utf16 && offset + end < fileSize) {
    end -= end % 2;
    const last = utf16 === "utf-16le" ? buffer.readUInt16LE(Math.max(0, end - 2)) : buffer.readUInt16BE(Math.max(0, end - 2));
    if (last >= 0xd800 && last <= 0xdbff) end -= 2;
  } else if (!utf16 && offset + end < fileSize && end > 0) {
    let sequenceStart = end;
    while (sequenceStart > end - 3 && sequenceStart > 0 && (buffer[sequenceStart] & 0xc0) === 0x80) sequenceStart--;
    if (sequenceStart < buffer.length && utf8SequenceLength(buffer[sequenceStart]) > end - sequenceStart) end = sequenceStart;
  }
  end = Math.max(0, end);
  const nextOffset = offset + end;
  const truncated = nextOffset < fileSize;
  const edit = offset !== 0 ? undefined
    : truncated ? { editable: false as const, reason: "size" as const }
    : textEditInfo(buffer.subarray(0, end));
  const content = utf16
    ? new TextDecoder(utf16, { ignoreBOM: true }).decode(buffer.subarray(offset === 0 ? 2 : 0, end))
    : buffer.toString("utf8", 0, end);
  return {
    content,
    nextOffset,
    truncated,
    binary: false,
    ...(edit ? { edit } : {}),
    size: fileSize,
    mtime: modifiedOf(chunk.stat),
    stat: chunk.stat,
  };
}

/** A file changed this recently may change again within the file system's clock tick, unseen by its times. */
const REMOTE_ETAG_MIN_AGE_MS = 2_000;

function remoteETag(stat: RemoteStat): string | null {
  if (Date.now() - stat.mtimeMs < REMOTE_ETAG_MIN_AGE_MS) return null;
  return `"${[stat.size, stat.mtimeMs].join("-")}"`;
}

/** Streams one SFTP byte range (inclusive) as a web ReadableStream, with backpressure. */
function createRemoteBodyStream(runtime: RemoteRuntime, filePath: string, start: number, end: number): ReadableStream<Uint8Array> {
  let closed = false;
  let activeStream: Readable | null = null;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let stream: Readable;
      try {
        stream = await runtime.client.openReadStream(filePath, start, end);
      } catch (error) {
        if (!closed) { closed = true; try { controller.error(error); } catch { /* client gone */ } }
        return;
      }
      if (closed) { stream.destroy(); return; }
      activeStream = stream;
      stream.on("data", (chunk: Buffer) => {
        if (closed) return;
        try {
          controller.enqueue(new Uint8Array(chunk));
          if ((controller.desiredSize ?? 1) <= 0) stream.pause();
        } catch {
          closed = true;
          stream.destroy();
        }
      });
      stream.once("end", () => {
        if (closed) return;
        closed = true;
        try { controller.close(); } catch { /* client gone */ }
      });
      stream.once("error", (error) => {
        if (closed) return;
        closed = true;
        try { controller.error(error); } catch { /* client gone */ }
      });
    },
    pull() {
      if (!closed) activeStream?.resume();
    },
    cancel() {
      closed = true;
      activeStream?.destroy();
    },
  });
}

/** A remote file's bytes as a streamed response, honoring one `Range`, or a 304 for a matching copy. */
async function remoteFileResponse(
  runtime: RemoteRuntime,
  filePath: string,
  stat: RemoteStat,
  contentType: string,
  requestHeaders: Headers,
  asDownload = false,
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": "no-cache, no-transform",
    "Accept-Ranges": "bytes",
    "Content-Disposition": contentDisposition(asDownload ? "attachment" : "inline", path.posix.basename(filePath), "download"),
    "X-Content-Type-Options": "nosniff",
  };
  if (contentType === "image/svg+xml") {
    headers["Content-Security-Policy"] =
      `default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; ${frameAncestorsDirective()}`;
    headers["Referrer-Policy"] = "no-referrer";
  }

  const etag = remoteETag(stat);
  if (etag) {
    headers.ETag = etag;
    if (namesETag(requestHeaders.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  }

  if (stat.size === 0) {
    return new Response(new Uint8Array(0), { headers: { ...headers, "Content-Length": "0" } });
  }

  const ifRange = requestHeaders.get("if-range");
  const rangeHeader = ifRange === null || ifRange === etag ? requestHeaders.get("range") : null;
  if (!rangeHeader) {
    return new Response(createRemoteBodyStream(runtime, filePath, 0, stat.size - 1), {
      headers: { ...headers, "Content-Length": String(stat.size) },
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match || (!match[1] && !match[2])) {
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${stat.size}` } });
  }

  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : stat.size - 1;
  if (!match[1] && match[2]) {
    const suffixLength = Number(match[2]);
    start = Math.max(stat.size - suffixLength, 0);
    end = stat.size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= stat.size) {
    return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${stat.size}` } });
  }

  end = Math.min(end, stat.size - 1);
  const chunkSize = end - start + 1;
  return new Response(createRemoteBodyStream(runtime, filePath, start, end), {
    status: 206,
    headers: { ...headers, "Content-Length": String(chunkSize), "Content-Range": `bytes ${start}-${end}/${stat.size}` },
  });
}

function remoteWatch(runtime: RemoteRuntime, filePath: string, request: NextRequest): Response {
  const encoder = new TextEncoder();
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let version = "";
  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data?: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`));
      };
      const stop = () => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        if (ping) clearInterval(ping);
        request.signal.removeEventListener("abort", stop);
        try { controller.close(); } catch { /* closed */ }
      };
      request.signal.addEventListener("abort", stop);
      const check = async () => {
        try {
          const stat = await runtime.client.stat(filePath);
          const next = `${stat.size}:${stat.mtimeMs}`;
          if (version && next !== version) {
            version = next;
            send("change", { size: stat.size, mtime: modifiedOf(stat) });
          } else if (!version) {
            version = next;
            send("connected");
          }
        } catch (error) {
          send("error", { message: error instanceof Error ? error.message : String(error) });
        }
      };
      void check();
      timer = setInterval(() => { void check(); }, 1000);
      timer.unref?.();
      ping = setInterval(() => send("ping"), 15000);
      ping.unref?.();
    },
    cancel() { closed = true; if (timer) clearInterval(timer); if (ping) clearInterval(ping); },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function handleRemoteFileGet(
  request: NextRequest,
  filePathInput: string,
  type: RemoteFileRequestType,
  sessionId: string | null,
): Promise<Response> {
  try {
    if (!sessionId) return jsonError("Remote is disconnected", 409);
    const runtime = await getRemoteRuntime(sessionId);
    if (!runtime) return jsonError("Remote is disconnected", 409);
    const auth = await authorize(runtime, filePathInput, type, sessionId);
    if (!auth.ok) return auth.response;
    const filePath = auth.filePath;
    const client = runtime.client;
    const searchParams = request.nextUrl.searchParams;

    if (type === "html-preview") {
      return jsonError("HTML preview is not available for remote files", 400);
    }

    if (type === "list") {
      const stat = await client.stat(filePath);
      if (!stat.isDirectory) return jsonError("Not a directory", 400);
      const showHidden = searchParams.get("hidden") === "1";
      const entries = await client.readdir(filePath);
      const listed = entries.filter((entry) => !ALWAYS_HIDDEN.has(entry.name) && (showHidden || !HIDDEN_NAMES.has(entry.name) && !entry.name.endsWith(".pyc")));
      listed.sort((a, b) => (a.stat.isDirectory === b.stat.isDirectory ? compareFileNames(a.name, b.name) : a.stat.isDirectory ? -1 : 1));
      return NextResponse.json({
        path: filePath,
        entries: listed.map((entry) => ({
          name: entry.name,
          isDir: entry.stat.isDirectory,
          size: entry.stat.size,
          modified: modifiedOf(entry.stat),
        })),
      });
    }

    if (type === "watch") {
      await client.stat(filePath);
      return remoteWatch(runtime, filePath, request);
    }

    const stat = await client.stat(filePath);

    if (type === "meta") {
      const mime = getImageMime(filePath) || getAudioMime(filePath) || getVideoMime(filePath) || getDocumentMime(filePath) || "text/plain";
      return NextResponse.json({
        size: stat.size,
        mtime: modifiedOf(stat),
        language: languageOfFile(filePath),
        mime,
        previewKind: documentPreviewKind(filePath),
      });
    }

    if (type === "read") {
      const mime = getImageMime(filePath) || getAudioMime(filePath) || getVideoMime(filePath) || getDocumentMime(filePath);
      if (mime) {
        if (!stat.isFile) return jsonError("Not a file", 400);
        if (mime.startsWith("image/") && stat.size > IMAGE_PREVIEW_MAX_BYTES) return jsonError("Image too large (>10MB)", 413);
        return await remoteFileResponse(runtime, filePath, stat, mime, request.headers, false);
      }
      if (!stat.isFile) return jsonError("Not a file", 400);
      const rawOffset = searchParams.get("offset") ?? "0";
      if (!/^\d+$/.test(rawOffset)) return jsonError("Invalid offset", 400);
      const offset = Number(rawOffset);
      if (!Number.isSafeInteger(offset) || offset > stat.size) return jsonError("Offset out of range", 400);
      const chunk = await readRemoteTextChunk(runtime, filePath, offset);
      const { stat: _stat, size: _size, mtime: _mtime, ...preview } = chunk;
      if (preview.edit?.editable && !auth.byRoot) preview.edit = { editable: false, reason: "access" };
      return NextResponse.json({
        ...preview,
        language: languageOfFile(filePath),
        size: chunk.size,
        mtime: chunk.mtime,
      });
    }

    if (type === "download") {
      if (!stat.isFile) return jsonError("Not a file", 400);
      const mime = getImageMime(filePath) || getAudioMime(filePath) || getVideoMime(filePath) || getDocumentMime(filePath) || "application/octet-stream";
      return await remoteFileResponse(runtime, filePath, stat, mime, request.headers, true);
    }

    if (type === "preview") {
      if (documentPreviewKind(filePath) !== "docx") return jsonError("Preview not supported", 400);
      if (stat.size > DOCX_PREVIEW_MAX_BYTES) return jsonError("Document too large (>10MB)", 413);
      const buffer = await client.readFile(filePath);
      const result = await mammoth.convertToHtml({ buffer }, { convertImage: mammoth.images.dataUri });
      const escapedTitle = path.posix.basename(filePath).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapedTitle}</title><style>body{font-family:system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;line-height:1.6}img{max-width:100%}</style></head><body>${result.value}</body></html>`;
      return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }

    return jsonError("Unsupported file request", 400);
  } catch (error) {
    return remotePathError(error);
  }
}

function validName(name: unknown): name is string {
  return typeof name === "string" && name.length > 0 && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\") && !name.includes("\0");
}

export async function handleRemoteFilePost(
  request: NextRequest,
  filePathInput: string,
  type: string,
  sessionId: string | null,
): Promise<Response> {
  try {
    if (!sessionId) return jsonError("Remote is disconnected", 409);
    const runtime = await getRemoteRuntime(sessionId);
    if (!runtime) return jsonError("Remote is disconnected", 409);
    const auth = await authorize(runtime, filePathInput, "read", sessionId);
    if (!auth.ok) return auth.response;
    if (!auth.byRoot) return jsonError("Access denied", 403);
    const filePath = auth.filePath;
    const client = runtime.client;

    if (type === "upload-check") {
      const body = await request.json().catch(() => null) as { paths?: unknown } | null;
      const uploadPaths = parseUploadPaths(body?.paths);
      if (!uploadPaths) return jsonError("paths must be an array of strings", 400);
      const validationError = validateUploadPaths(uploadPaths);
      if (validationError) return jsonError(validationError, 400);
      const directoryStat = await client.stat(filePath);
      if (!directoryStat.isDirectory) return jsonError("Not a directory", 400);
      return NextResponse.json(await inspectRemoteUploadTargets(client, filePath, uploadPaths));
    }

    if (type === "upload") {
      const strategy = parseUploadConflictStrategy(request.nextUrl.searchParams.get("conflict"));
      if (!strategy) return jsonError("Invalid conflict strategy", 400);
      let formData: FormData;
      try {
        formData = await parseFormDataWithinLimit(request, MAX_UPLOAD_REQUEST_BYTES);
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) return jsonError("Uploads must total 100MB or less", 413);
        throw error;
      }
      const files = formData.getAll("files").filter((entry): entry is File => typeof entry !== "string");
      if (files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) {
        return jsonError("Uploads must total 100MB or less", 413);
      }
      const pathEntries = formData.getAll("paths");
      if (pathEntries.length > 0 && (pathEntries.length !== files.length || pathEntries.some((entry) => typeof entry !== "string"))) {
        return jsonError("paths must name each file", 400);
      }
      const uploadPaths = pathEntries.length > 0 ? pathEntries as string[] : files.map((file) => file.name);
      const validationError = validateUploadPaths(uploadPaths);
      if (validationError) return jsonError(validationError, 400);
      const directoryStat = await client.stat(filePath);
      if (!directoryStat.isDirectory) return jsonError("Not a directory", 400);
      const inspection = await inspectRemoteUploadTargets(client, filePath, uploadPaths);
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
      for (const [index, file] of files.entries()) {
        const uploadPath = uploadPaths[index];
        if (conflictSet.has(uploadPath) && strategy === "skip") { skipped.push(uploadPath); continue; }
        if (conflictSet.has(uploadPath) && nonReplaceableSet.has(uploadPath)) {
          errors.push({ name: uploadPath, error: "Cannot replace a directory or symbolic link" });
          continue;
        }
        try {
          const destination = await prepareRemoteDestination(client, filePath, uploadPath);
          await client.writeFile(destination, Buffer.from(await file.arrayBuffer()));
          uploaded.push(uploadPath);
        } catch (error) {
          errors.push({ name: uploadPath, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return NextResponse.json({ uploaded, skipped, errors }, { status: errors.length > 0 ? 207 : 200 });
    }

    if (type === "write") {
      if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
        return jsonError("Content-Type must be application/json", 415);
      }
      const body = await request.json().catch(() => null) as { text?: unknown; base?: unknown } | null;
      if (!body || typeof body.text !== "string" || typeof body.base !== "string" || !/^[0-9a-f]{64}$/.test(body.base)) {
        return jsonError("text and base are required", 400);
      }
      const stat = await client.stat(filePath);
      if (!stat.isFile) return jsonError("Not a file", 400);
      const current = await client.readFile(filePath);
      if (sha256Hex(current) !== body.base) return jsonError("The file changed on disk", 409);
      const bytes = encodeEditedText(body.text, current);
      await client.writeFile(filePath, bytes);
      return NextResponse.json({ sha256: sha256Hex(bytes) });
    }

    if (type === "mkdir" || type === "move" || type === "delete") {
      if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
        return jsonError("Content-Type must be application/json", 415);
      }
      const body = await request.json().catch(() => null) as { name?: unknown; destination?: unknown; isDir?: unknown } | null;
      if (type === "mkdir") {
        if (!validName(body?.name)) return jsonError("Invalid folder name", 400);
        const target = path.posix.join(filePath, body.name);
        await client.mkdir(target);
        return NextResponse.json({ path: target });
      }
      if (type === "move") {
        if (typeof body?.destination !== "string" || !body.destination) return jsonError("destination must be a folder path", 400);
        if (!validName(body.name)) return jsonError("Invalid name", 400);
        const destinationAccess = await resolveRemotePathAccess(runtime, body.destination, sessionId);
        if (!isWithinRoot(destinationAccess.mapped, destinationAccess.root) || !destinationAccess.byRoot) {
          return jsonError("Access denied", 403);
        }
        if (filePath === normalizeRemotePath(runtime.state.cwd || "")) return jsonError("Cannot move root", 400);
        const target = path.posix.join(destinationAccess.mapped, body.name);
        await client.rename(filePath, target);
        return NextResponse.json({ path: target });
      }
      if (filePath === normalizeRemotePath(runtime.state.cwd || "")) return jsonError("Cannot delete root", 400);
      const stat = await client.stat(filePath);
      if (stat.isDirectory) {
        if (body?.isDir === false) return jsonError("Target is a directory", 400);
        const result = await client.exec(`rm -rf -- ${shellQuote(filePath)}`, { timeoutMs: 30_000, signal: request.signal });
        if (result.exitCode !== 0) return jsonError(result.output || "Delete failed", 500);
      } else {
        await client.unlink(filePath);
      }
      return NextResponse.json({ ok: true });
    }

    return jsonError("Unsupported remote file operation", 400);
  } catch (error) {
    return remotePathError(error);
  }
}
