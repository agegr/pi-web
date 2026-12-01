import { encodeFilePathForApi } from "./file-paths";
import type { UploadConflictStrategy, UploadResponse } from "./file-upload-client";
import { UPLOAD_CHUNK_BYTES } from "./file-upload-shared";

interface SessionReply extends UploadResponse {
  uploadId?: string;
  offset?: number;
  hashes?: string[];
  result?: UploadResponse;
}

function checkpointKey(directory: string, file: File, strategy: UploadConflictStrategy): string {
  return "pi-web:upload:" + JSON.stringify([directory, file.name, file.size, file.lastModified, strategy]);
}

export function savedUploadId(directory: string, file: File, strategy: UploadConflictStrategy): string | null {
  try {
    return sessionStorage.getItem(checkpointKey(directory, file, strategy));
  } catch {
    return null;
  }
}

async function verifiedOffset(file: File, { offset, hashes, result }: SessionReply): Promise<number | null> {
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > file.size) return null;
  if (offset !== file.size && (offset % UPLOAD_CHUNK_BYTES !== 0 || result)) return null;
  if (!Array.isArray(hashes) || hashes.length !== Math.ceil(offset / UPLOAD_CHUNK_BYTES)) return null;
  if (hashes.length && !globalThis.crypto?.subtle) return null;
  // The name, size and modification time only locate a candidate. Two different
  // files can share all three. Verify the bytes before skipping them on the wire.
  for (let i = 0; i < hashes.length; i++) {
    const start = i * UPLOAD_CHUNK_BYTES;
    const bytes = await file.slice(start, Math.min(start + UPLOAD_CHUNK_BYTES, offset)).arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (hex !== hashes[i]) return null;
  }
  return offset;
}

/** Each acknowledged chunk survives an interrupted request or a reload of this tab. */
export async function uploadLargeFile(
  directory: string,
  file: File,
  strategy: UploadConflictStrategy,
  reportBytes: (bytes: number) => void,
): Promise<{ status: number; data: UploadResponse }> {
  const url = `/api/files/${encodeFilePathForApi(directory)}`;
  const key = checkpointKey(directory, file, strategy);
  let id = savedUploadId(directory, file, strategy);
  function forget() {
    try {
      if (sessionStorage.getItem(key) === id) sessionStorage.removeItem(key);
    } catch { /* Storage can be disabled. */ }
  }
  async function post(action: string, body: string | Blob = "{}", offset?: number): Promise<{ status: number; data: SessionReply }> {
    const query = new URLSearchParams({ type: action });
    if (id) query.set("uploadId", id);
    if (offset !== undefined) query.set("offset", String(offset));
    const request = {
      method: "POST",
      headers: { "Content-Type": typeof body === "string" ? "application/json" : "application/octet-stream" },
      body,
    };
    // Replaying a chunk or finish is idempotent, even when its reply was lost.
    // Never retry start: the server may already have created its staging file.
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(url + "?" + query, request);
        if (attempt === 0 && action !== "upload-start" &&
            (response.status === 408 || response.status === 429 || response.status >= 500)) {
          await response.body?.cancel();
          continue;
        }
        const data: SessionReply = response.ok
          ? await response.json()
          : await response.json().catch(() => ({ error: `Upload failed (HTTP ${response.status})` }));
        return { status: response.status, data };
      } catch (error) {
        if (action === "upload-start") throw error;
        if (attempt === 0) continue;
        if (error instanceof TypeError && id && globalThis.crypto?.subtle && savedUploadId(directory, file, strategy) === id) {
          return { status: 207, data: { errors: [{ name: file.name, error: error.message, canResume: true }] } };
        }
        throw error;
      }
    }
  }

  let offset = 0;
  if (id) {
    const state = await post("upload-status");
    const confirmed = state.status === 200 ? await verifiedOffset(file, state.data) : null;
    if (confirmed !== null) {
      offset = confirmed;
      if (state.data.result) {
        forget();
        return { status: 200, data: state.data.result };
      }
    } else if (state.status === 404 || state.status === 200) {
      // An expired session or changed file starts fresh. Plain HTTP also comes
      // here as it has no Web Crypto to establish the identity of a saved prefix.
      forget();
      id = null;
    } else {
      return state;
    }
  }
  if (!id) {
    const start = await post("upload-start", JSON.stringify({ name: file.name, size: file.size, conflict: strategy }));
    if (start.status !== 200 || start.data.skipped?.length) return start;
    if (!start.data.uploadId) throw new Error("Missing upload ID");
    id = start.data.uploadId;
    try {
      sessionStorage.setItem(key, id);
    } catch { /* This transfer can still retry chunks without a saved checkpoint. */ }
  }

  reportBytes(offset);
  while (offset < file.size) {
    const chunk = file.slice(offset, offset + UPLOAD_CHUNK_BYTES);
    const reply = await post("upload-chunk", chunk, offset);
    if (reply.status !== 200) return reply;
    offset += chunk.size;
    if (reply.data.offset !== offset) throw new Error("Unexpected upload offset");
    reportBytes(offset);
  }
  const result = await post("upload-finish");
  if (result.status === 200 || result.data.conflicts?.length) forget();
  return result;
}
