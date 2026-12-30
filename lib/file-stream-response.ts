import fs from "fs";
import path from "path";
import { contentDisposition } from "./content-disposition";
import { frameAncestorsDirective } from "./frame-ancestors";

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

/** A file changed this recently may change again within the file system's clock tick, unseen by its times. */
const ETAG_MIN_AGE_MS = 2_000;

/** A strong validator of a file's bytes, or null while they may still be changing. */
function fileETag(stat: fs.Stats): string | null {
  if (Date.now() - Math.max(stat.mtimeMs, stat.ctimeMs) < ETAG_MIN_AGE_MS) return null;
  return `"${[stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join("-")}"`;
}

/** Whether an `If-None-Match` list names `etag`, by the weak comparison the header asks for. */
export function namesETag(ifNoneMatch: string | null, etag: string): boolean {
  return ifNoneMatch?.split(",").some((item) => item.trim().replace(/^W\//, "") === etag) ?? false;
}

/**
 * A file's bytes as a response, honoring one `Range`, or a 304 for a copy the
 * browser holds and the file still matches. `extraHeaders` are set last, so a
 * caller can replace the defaults (the HTML preview's own policy).
 */
export function streamFile(
  filePath: string,
  stat: fs.Stats,
  contentType: string,
  requestHeaders: Headers,
  asDownload = false,
  extraHeaders: Record<string, string> = {},
): Response {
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
  Object.assign(headers, extraHeaders);

  const etag = headers["Cache-Control"].includes("no-store") ? null : fileETag(stat);
  if (etag) {
    headers.ETag = etag;
    if (namesETag(requestHeaders.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  }

  // A range that continues a copy of other bytes (`If-Range`) gets the whole file.
  const ifRange = requestHeaders.get("if-range");
  const rangeHeader = ifRange === null || ifRange === etag ? requestHeaders.get("range") : null;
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
