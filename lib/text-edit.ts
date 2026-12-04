import { createHash } from "crypto";

/**
 * In-place editing of one existing text file (ADR 0009). The viewer edits a
 * file only when its bytes survive the round trip through a textarea's string
 * exactly: UTF-8 (a BOM is kept), and one kind of line break, which the save
 * writes back. Everything here is pure, so the read route and the save agree.
 */

/** Why the viewer offers no editing for a whole text file it shows. */
export type TextEditBlockReason = "size" | "encoding" | "lineEndings" | "access";

export type TextEditInfo =
  | { editable: true; sha256: string }
  | { editable: false; reason: TextEditBlockReason };

/** A save's body: the edited text, at most this many bytes of JSON. */
export const MAX_TEXT_EDIT_REQUEST_BYTES = 4 * 1024 * 1024;

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function hasUtf16Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
}

interface LineBreaks {
  crlf: number;
  lf: number;
  cr: number;
}

function countLineBreaks(bytes: Uint8Array): LineBreaks {
  const counts: LineBreaks = { crlf: 0, lf: 0, cr: 0 };
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index];
    if (byte === 0x0d) {
      if (bytes[index + 1] === 0x0a) {
        counts.crlf++;
        index++;
      } else {
        counts.cr++;
      }
    } else if (byte === 0x0a) {
      counts.lf++;
    }
  }
  return counts;
}

/**
 * Whether a whole file's bytes round-trip through an edit: valid UTF-8, and
 * line breaks all LF or all CRLF (a textarea's value always uses LF, so the
 * save has one style to write back). A lone CR counts as mixed.
 */
export function textEditBlock(bytes: Uint8Array): "encoding" | "lineEndings" | null {
  if (hasUtf16Bom(bytes)) return "encoding";
  const body = hasUtf8Bom(bytes) ? bytes.subarray(3) : bytes;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return "encoding";
  }
  const breaks = countLineBreaks(body);
  if (breaks.cr > 0 || (breaks.crlf > 0 && breaks.lf > 0)) return "lineEndings";
  return null;
}

/** What a whole-file read tells the viewer about editing it. */
export function textEditInfo(bytes: Uint8Array): TextEditInfo {
  const reason = textEditBlock(bytes);
  return reason ? { editable: false, reason } : { editable: true, sha256: sha256Hex(bytes) };
}

export class TextEditError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * The bytes to write for `text` over the file's `current` bytes, which the
 * caller has checked against the hash the editor started from. The current
 * file decides the BOM and the line breaks, so the editor never carries them.
 */
export function encodeEditedText(text: string, current: Uint8Array): Buffer {
  if (text.includes("\r")) throw new TextEditError(400, "Text must use LF line breaks");
  const block = textEditBlock(current);
  if (block) throw new TextEditError(409, "The file can no longer be edited here");
  const body = hasUtf8Bom(current) ? current.subarray(3) : current;
  const crlf = countLineBreaks(body).crlf > 0;
  const encoded = Buffer.from(crlf ? text.replace(/\n/g, "\r\n") : text, "utf8");
  return hasUtf8Bom(current) ? Buffer.concat([UTF8_BOM, encoded]) : encoded;
}
