import { encodeFilePathForApi } from "./file-paths";

/** Browser side of the explorer's `mkdir`, `move` and `delete` (`lib/file-manage.ts`). */
async function post(target: string, type: string, body: object, sessionId?: string | null): Promise<{ path?: string }> {
  const res = await fetch(`/api/files/${encodeFilePathForApi(target)}?type=${type}${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ""}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({})) as { path?: string; error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (HTTP ${res.status})`);
  return data;
}

/** @returns The new folder's path */
export async function createFolder(parent: string, name: string, sessionId?: string | null): Promise<string> {
  return (await post(parent, "mkdir", { name }, sessionId)).path ?? "";
}

/** Moves `source` into `destination` as `name`; returns where it landed. */
export async function moveFileEntry(source: string, destination: string, name: string, sessionId?: string | null): Promise<string> {
  return (await post(source, "move", { destination, name }, sessionId)).path ?? "";
}

/** `isDir`: what the user was asked about; a folder is not deleted as a file. */
export async function deleteFileEntry(source: string, isDir: boolean, sessionId?: string | null): Promise<void> {
  await post(source, "delete", { isDir }, sessionId);
}

/**
 * What an explorer row carries while dragged, under its own type so a drop
 * tells it from a file or text from another app: its path, and the mention
 * the composer inserts when it lands there.
 */
export const FILE_ENTRY_DRAG_MIME = "application/x-pi-web-file";

export function fileEntryDragData(path: string, mention: string): string {
  return JSON.stringify({ path, mention });
}

interface DragSource {
  types: readonly string[];
  getData(format: string): string;
}

/** The dragged row's mention, or null when this drag is not an explorer row. */
export function readFileEntryMention(dataTransfer: DragSource): string | null {
  if (!dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) return null;
  try {
    const parsed = JSON.parse(dataTransfer.getData(FILE_ENTRY_DRAG_MIME)) as { mention?: unknown };
    return typeof parsed.mention === "string" && parsed.mention ? parsed.mention : null;
  } catch {
    return null;
  }
}

export type SaveTextFileResult =
  | { ok: true; sha256: string }
  | { ok: false; conflict: true }
  | { ok: false; conflict: false; error: string };

/**
 * The file viewer's save (`?type=write`, ADR 0009): `base` is the hash of the
 * bytes the editor started from. A conflict means the file changed on disk
 * and nothing was written.
 */
export async function saveTextFile(filePath: string, text: string, base: string, sessionId?: string | null): Promise<SaveTextFileResult> {
  let res: Response;
  try {
    res = await fetch(`/api/files/${encodeFilePathForApi(filePath)}?type=write${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ""}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, base }),
    });
  } catch (error) {
    return { ok: false, conflict: false, error: error instanceof Error ? error.message : String(error) };
  }
  const data = await res.json().catch(() => ({})) as { sha256?: string; error?: string };
  if (res.status === 409) return { ok: false, conflict: true };
  if (!res.ok || typeof data.sha256 !== "string") {
    return { ok: false, conflict: false, error: data.error ?? `Request failed (HTTP ${res.status})` };
  }
  return { ok: true, sha256: data.sha256 };
}
