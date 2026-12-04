import fs from "fs";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { FileManageError, resolveManagedEntry } from "./file-manage";
import { replaceFileContentsSync } from "./file-upload";
import { encodeEditedText, MAX_TEXT_EDIT_REQUEST_BYTES, sha256Hex, TextEditError } from "./text-edit";

const SHA256_HEX = /^[0-9a-f]{64}$/;
// The largest file a `base` can describe: one this save wrote, its body's
// text with every LF turned into CRLF. The editor itself reads at most 256 KiB.
const MAX_BASE_FILE_BYTES = 2 * MAX_TEXT_EDIT_REQUEST_BYTES;

/** The file changed since the editor read it (`base` no longer matches). */
export class TextEditConflictError extends TextEditError {
  constructor() {
    super(409, "The file changed on disk");
  }
}

function editableEntry(target: string, allowedRoots: Set<string>): { path: string; size: number } {
  const entry = resolveManagedEntry(target, allowedRoots);
  if (!entry.stat.isFile()) throw new FileManageError(400, "Not a file");
  return { path: entry.path, size: entry.stat.size };
}

/** The managed regular file a save may replace, or why not. */
export function resolveEditableFile(target: string, allowedRoots: Set<string>): string {
  return editableEntry(target, allowedRoots).path;
}

/**
 * Authorizes `target` again, requires the same real file as before, and
 * returns its bytes when they can still be the ones the editor read. The
 * resolved path is a string: a folder on it replaced by a link while the save
 * waited would send the read or the write elsewhere, so each is preceded by
 * this. Synchronous, so nothing runs between it and the step it guards. A
 * file larger than any `base` can describe is a conflict without being read.
 */
function readSameEditableFile(target: string, allowedRoots: Set<string>, filePath: string): Buffer {
  const entry = editableEntry(target, allowedRoots);
  if (entry.path !== filePath || entry.size > MAX_BASE_FILE_BYTES) throw new TextEditConflictError();
  return fs.readFileSync(filePath);
}

/**
 * Replaces an existing text file with the editor's `text` (ADR 0009). `base`
 * is the hash of the bytes the editor started from; a file that no longer has
 * them is left alone. The check and the write run in pi's per-file mutation
 * queue, so an agent's `edit` or `write` in this process cannot land between
 * them. Once the queue is reached the path is authorized again and the file
 * read, staged and renamed in one synchronous step, so the write goes to the
 * folder that check saw; the path and the hash are checked once more just
 * before the rename, for another process. Only replaces: a missing path, a
 * folder or a link is refused.
 */
export async function writeEditedTextFile(
  target: string,
  text: unknown,
  base: unknown,
  allowedRoots: Set<string>,
): Promise<{ sha256: string }> {
  if (typeof text !== "string") throw new TextEditError(400, "text must be a string");
  if (typeof base !== "string" || !SHA256_HEX.test(base)) throw new TextEditError(400, "base must be a SHA-256 hash");
  const filePath = resolveEditableFile(target, allowedRoots);
  return withFileMutationQueue(filePath, async () => {
    // From here to the rename nothing is awaited: the staging folder, the
    // staging file and the rename all go where this authorization looked.
    const current = readSameEditableFile(target, allowedRoots, filePath);
    if (sha256Hex(current) !== base) throw new TextEditConflictError();
    const bytes = encodeEditedText(text, current);
    replaceFileContentsSync(filePath, bytes, () => {
      // Only another process can have changed anything since; check once more.
      if (sha256Hex(readSameEditableFile(target, allowedRoots, filePath)) !== base) throw new TextEditConflictError();
    });
    return { sha256: sha256Hex(bytes) };
  });
}
