import { NextResponse } from "next/server";
import { readSessionEntryById } from "@/lib/session-entry-read";
import { MAX_TOOL_RESULT_IMAGE_BYTES, TOOL_RESULT_IMAGE_MIMES } from "@/lib/tool-result-images";
import { isRecord } from "@/lib/is-record";

function readBase64Image(block: unknown): { data: string; mime: string } | null {
  if (!isRecord(block) || block.type !== "image") return null;

  if (typeof block.data === "string" && typeof block.mimeType === "string") {
    return { data: block.data, mime: block.mimeType };
  }

  if (
    isRecord(block.source) &&
    block.source.type === "base64" &&
    typeof block.source.data === "string" &&
    typeof block.source.media_type === "string"
  ) {
    return { data: block.source.data, mime: block.source.media_type };
  }

  return null;
}

function decodeBoundedBase64(data: string): Uint8Array | null {
  // Reject malformed and obviously oversized payloads before allocating.
  if (
    data.length === 0 ||
    data.length > Math.ceil(MAX_TOOL_RESULT_IMAGE_BYTES * 4 / 3) + 4 ||
    data.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  ) {
    return null;
  }

  const bytes = Buffer.from(data, "base64");
  if (bytes.length === 0 || bytes.length > MAX_TOOL_RESULT_IMAGE_BYTES) return null;
  return new Uint8Array(bytes);
}

async function preview(bytes: Uint8Array, mime: string): Promise<Buffer | null> {
  // Restrict the decoder to ordinary raster uploads and bound decoded dimensions.
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const png = mime === "image/png" && b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const jpeg = mime === "image/jpeg" && b[0] === 255 && b[1] === 216 && b[2] === 255;
  if (!png && !jpeg) return null;
  try {
    const { default: sharp } = await import("sharp");
    return await sharp(b, { limitInputPixels: 24_000_000 })
      .rotate().resize(480, 480, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78, effort: 2 }).toBuffer();
  } catch {
    return null;
  }
}

export async function historyImageResponse(
  req: Request,
  { id, entryId }: { id: string; entryId: string },
  role: "user" | "toolResult",
) {
  const query = new URL(req.url).searchParams;
  const blockIndexParam = query.get("blockIndex");
  const blockIndex = blockIndexParam && /^\d+$/.test(blockIndexParam) ? Number(blockIndexParam) : Number.NaN;
  if (!Number.isSafeInteger(blockIndex) || blockIndex < 0) {
    return NextResponse.json({ error: "Valid blockIndex is required" }, { status: 400 });
  }

  try {
    const read = await readSessionEntryById(id, entryId);
    if (!read) return NextResponse.json({ error: "Session not found" }, { status: 404 });

    const { entry } = read;
    if (!entry || entry.type !== "message" || entry.message.role !== role || !Array.isArray(entry.message.content)) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    const image = readBase64Image(entry.message.content[blockIndex]);
    if (!image) return NextResponse.json({ error: "Message image not found" }, { status: 404 });
    if (!TOOL_RESULT_IMAGE_MIMES.has(image.mime)) {
      return NextResponse.json({ error: "Unsupported image type" }, { status: 415 });
    }

    const bytes = decodeBoundedBase64(image.data);
    if (!bytes) return NextResponse.json({ error: "Invalid or oversized image data" }, { status: 413 });

    const thumb = role === "user" && query.get("preview") === "1" ? await preview(bytes, image.mime) : null;
    const output = thumb ?? bytes;
    const body = new ArrayBuffer(output.byteLength);
    new Uint8Array(body).set(output);
    return new Response(body, {
      headers: {
        "Content-Type": thumb ? "image/webp" : image.mime,
        "Content-Length": String(output.byteLength),
        // A session's entry id and block index name these bytes for good: pi
        // only appends, a migration's rewrite keeps every entry, and a context
        // edit leaves raw history alone. Revalidating re-sent multi-MB images
        // and decoded their base64 again on each view.
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
