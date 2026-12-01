import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { errorCode, errorMessage } from "./errors";
import { inspectUploadTargets, isGitName, parseUploadConflictStrategy, validateUploadFileNames, type UploadConflictStrategy } from "./file-upload";
import { UPLOAD_CHUNK_BYTES } from "./file-upload-shared";
import { serializeByKey } from "./key-serializer";
import { hasJsonContentType } from "./request-security";

type Result = { uploaded: string[] } | { skipped: string[] };
interface Upload {
  directory: string;
  name: string;
  size: number;
  strategy: UploadConflictStrategy;
  partial: string;
  offset: number;
  hashes: string[];
  result?: Result;
  timer?: ReturnType<typeof setTimeout>;
}

const IDLE_MS = 60 * 60 * 1000;
const key = Symbol.for("pi-web.chunked-uploads");
const lock = Symbol.for("pi-web.chunked-upload-lock");
const store = globalThis as typeof globalThis & { [key]?: Map<string, Upload> };
const uploads = store[key] ??= new Map<string, Upload>();

class UploadError extends Error {
  constructor(message: string, readonly status = 400, readonly details?: { conflicts: string[]; nonReplaceable: string[] }) { super(message); }
}

async function forget(id: string, upload: Upload) {
  await fs.promises.rm(upload.partial, { force: true });
  uploads.delete(id);
}

function expireWhenIdle(id: string, upload: Upload) {
  const timer = setTimeout(() => {
    void serializeByKey(lock, id, async () => {
      if (uploads.get(id)?.timer === timer) await forget(id, upload);
    }).catch(console.error);
  }, IDLE_MS);
  timer.unref();
  upload.timer = timer;
}

async function createPartial() {
  // A project can contain links or be shared with other users. Keep the
  // long-lived partial outside it and scope it to this pi agent directory.
  const directory = path.join(getAgentDir(), "pi-web-uploads");
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.promises.lstat(directory);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
    throw new UploadError("Upload staging directory must be private", 500);
  }
  // The active table dies with the process. Collect abandoned partials left
  // by a crash on the next upload; each accepted chunk updates its mtime.
  const root = await fs.promises.realpath(directory);
  const active = new Set(Array.from(uploads.values(), (upload) => upload.partial));
  for (const entry of await fs.promises.readdir(root, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[\da-f-]{36}\.part$/.test(entry.name)) continue;
    const file = path.join(root, entry.name);
    if (active.has(file)) continue;
    const stat = await fs.promises.stat(file).catch(() => null);
    if (stat && stat.mtimeMs < Date.now() - IDLE_MS) await fs.promises.rm(file, { force: true });
  }
  const file = path.join(root, randomUUID() + ".part");
  await fs.promises.writeFile(file, "", { flag: "wx", mode: 0o600 });
  return file;
}

/** Apply the same conflict policy at selection and again at publication. */
function shouldSkip(directory: string, name: string, strategy: UploadConflictStrategy): boolean {
  const inspection = inspectUploadTargets(directory, [name]);
  if (!inspection.conflicts.length) return false;
  if (strategy === "skip") return true;
  if (strategy === "error") throw new UploadError("File already exists", 409, inspection);
  if (inspection.nonReplaceable.length) throw new UploadError("Cannot replace a directory or symbolic link");
  return false;
}

async function start(request: Request, directory: string) {
  if (!hasJsonContentType(request)) throw new UploadError("Content-Type must be application/json", 415);
  const body = await request.json().catch(() => null);
  const name = body?.name;
  const strategy = parseUploadConflictStrategy(body?.conflict ?? null);
  if (typeof name !== "string" || isGitName(name)) throw new UploadError("Invalid file name");
  const invalid = validateUploadFileNames([name]);
  if (invalid) throw new UploadError(invalid);
  if (!strategy || !Number.isSafeInteger(body.size) || body.size < 0) throw new UploadError("Invalid upload size or conflict strategy");
  if (shouldSkip(directory, name, strategy)) return Response.json({ skipped: [name] });
  const partial = await createPartial();
  const id = randomUUID();
  const upload: Upload = { directory, name, size: body.size, strategy, partial, hashes: [], offset: 0 };
  uploads.set(id, upload);
  expireWhenIdle(id, upload);
  return Response.json({ uploadId: id, offset: 0 });
}

async function receiveChunk(request: Request, upload: Upload, rawOffset: string | null) {
  const offset = rawOffset && /^\d+$/.test(rawOffset) ? Number(rawOffset) : NaN;
  if (!Number.isSafeInteger(offset) || offset % UPLOAD_CHUNK_BYTES !== 0 || offset > upload.offset || offset >= upload.size) {
    throw new UploadError("Unexpected chunk offset", 409);
  }
  const length = Math.min(UPLOAD_CHUNK_BYTES, upload.size - offset);
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) !== length) throw new UploadError("Invalid chunk length", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new UploadError("Missing chunk body");
  const hash = createHash("sha256");
  let file: fs.promises.FileHandle | undefined;
  let received = 0;
  try {
    if (offset === upload.offset) {
      file = await fs.promises.open(upload.partial, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0));
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (received + value.length > length) throw new UploadError("Chunk is too large", 413);
      if (file) {
        for (let done = 0; done < value.length;) {
          const { bytesWritten } = await file.write(value, done, value.length - done, offset + received + done);
          if (!bytesWritten) throw new Error("Short write");
          done += bytesWritten;
        }
      }
      hash.update(value);
      received += value.length;
    }
    if (received !== length) throw new UploadError("Incomplete chunk");
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (file) await file.truncate(offset);
    throw error;
  } finally {
    reader.releaseLock();
    await file?.close();
  }
  const digest = hash.digest("hex");
  if (file) {
    upload.hashes.push(digest);
    upload.offset += length;
  } else if (upload.hashes[offset / UPLOAD_CHUNK_BYTES] !== digest) {
    throw new UploadError("Chunk differs from the accepted data", 409);
  }
  return Response.json({ offset: offset + length });
}

/** On FAT and some network shares hard links are unavailable. Fall back to
 * the multipart route's exclusive-create semantics; the final local copy may
 * be visible while in progress, but cannot overwrite a concurrent creation. */
async function publishNew(ready: string, destination: string) {
  try {
    fs.linkSync(ready, destination);
  } catch (error) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"].includes(errorCode(error) ?? "")) throw error;
    await fs.promises.copyFile(ready, destination, fs.constants.COPYFILE_EXCL);
  }
}

async function finish(upload: Upload) {
  if (upload.result) return Response.json(upload.result);
  if (upload.offset !== upload.size) throw new UploadError("Upload is incomplete", 409);
  const { directory, name, partial, strategy } = upload;
  const destination = path.join(directory, name);
  let temporary: string | undefined;
  let ready = partial;
  try {
    // Stage a cross-device publish beside the destination so the ordinary
    // link/rename path and replacements still publish the whole file at once.
    if (fs.realpathSync(directory) !== directory) throw new UploadError("Upload folder changed", 409);
    const source = fs.lstatSync(partial);
    if (!source.isFile()) throw new UploadError("Upload staging file changed", 409);
    if (source.dev !== fs.statSync(directory).dev) {
      temporary = fs.mkdtempSync(path.join(directory, ".pi-upload-"));
      ready = path.join(temporary, "upload");
      await fs.promises.copyFile(partial, ready, fs.constants.COPYFILE_EXCL);
    }
    if (fs.realpathSync(ready) !== ready || fs.realpathSync(directory) !== directory) throw new UploadError("Upload path changed", 409);
    try {
      fs.chmodSync(ready, 0o666 & ~process.umask());
      // No other process can take the name between a check and this create.
      await publishNew(ready, destination);
      upload.result = { uploaded: [name] };
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      if (fs.realpathSync(directory) !== directory) throw new UploadError("Upload folder changed", 409);
      if (shouldSkip(directory, name, strategy)) {
        upload.result = { skipped: [name] };
      } else {
        const existing = fs.lstatSync(destination);
        if (strategy !== "overwrite" || !existing.isFile()) throw new UploadError("Destination changed", 409);
        fs.chmodSync(ready, existing.mode & 0o777);
        fs.renameSync(ready, destination);
        upload.result = { uploaded: [name] };
      }
    }
    await fs.promises.rm(partial, { force: true });
    return Response.json(upload.result);
  } finally {
    if (temporary) await fs.promises.rm(temporary, { recursive: true, force: true });
  }
}

/** Every action reaches here after the route resolves and authorizes the directory. */
export async function handleChunkedUpload(request: Request, directory: string, action: string): Promise<Response> {
  try {
    if (action === "upload-start") return await start(request, directory);
    const params = new URL(request.url).searchParams;
    const id = params.get("uploadId") ?? "";
    return await serializeByKey(lock, id, async () => {
      const upload = uploads.get(id);
      if (!upload || upload.directory !== directory) throw new UploadError("Upload expired or not found", 404);
      clearTimeout(upload.timer);
      try {
        if (action === "upload-chunk") return await receiveChunk(request, upload, params.get("offset"));
        if (action === "upload-finish") return await finish(upload);
        if (action === "upload-cancel") {
          await forget(id, upload);
          return Response.json({});
        }
        if (!upload.result) {
          const now = new Date();
          await fs.promises.utimes(upload.partial, now, now);
        }
        return Response.json({ offset: upload.offset, hashes: upload.hashes, result: upload.result });
      } finally {
        if (uploads.has(id)) expireWhenIdle(id, upload);
      }
    });
  } catch (error) {
    return Response.json({ error: errorMessage(error), ...(error instanceof UploadError && error.details) }, {
      status: error instanceof UploadError ? error.status : 500,
    });
  }
}
