import fs from "fs";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { FileManageError, resolveManagedEntry } from "./file-manage";
import { replaceFileContents } from "./file-upload";
import { encodeEditedText, sha256Hex, TextEditError } from "./text-edit";

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** The file changed since the editor read it (`base` no longer matches). */
export class TextEditConflictError extends TextEditError {
  constructor() {
    super(409, "The file changed on disk");
  }
}

/** The managed regular file a save may replace, or why not. */
export function resolveEditableFile(target: string, allowedRoots: Set<string>): string {
  const entry = resolveManagedEntry(target, allowedRoots);
  if (!entry.stat.isFile()) throw new FileManageError(400, "Not a file");
  return entry.path;
}

/**
 * Replaces an existing text file with the editor's `text` (ADR 0009). `base`
 * is the hash of the bytes the editor started from; a file that no longer has
 * them is left alone. The check and the write run in pi's per-file mutation
 * queue, so an agent's `edit` or `write` in this process cannot land between
 * them, and the hash is taken once more just before the rename for any other
 * writer. Only replaces: a missing path, a folder or a link is refused.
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
    const current = await fs.promises.readFile(filePath);
    if (sha256Hex(current) !== base) throw new TextEditConflictError();
    const bytes = encodeEditedText(text, current);
    await replaceFileContents(filePath, bytes, () => {
      if (sha256Hex(fs.readFileSync(filePath)) !== base) throw new TextEditConflictError();
    });
    return { sha256: sha256Hex(bytes) };
  });
}
